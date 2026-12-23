const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const { randomUUID } = require("crypto");
const debugLogger = require("./debugLogger");
const { normalizeUserContext } = require("./userContextBlock.js");
const { lockTranscriptSpeaker } = require("./transcriptSpeakerState.js");
const { buildNoteSearchQuery } = require("./noteSearch");
const peopleResolver = require("./peopleResolver");
const { normalizeMarkZeros } = require("./recordingMarks.js");
const { resolveDateRange } = require("./searchDateRange");
const { MODEL_ID: SPEAKER_MODEL_ID, l2Normalize } = require("./speakerEmbeddings");
const { MAX_CALL_SPLITS } = require("./noteCallSplit.js");
const {
  captureSpeakerNames,
  parseRecord: parseSpeakerNamesRecord,
  reanchorBySpeakerId,
} = require("./noteSpeakerNames.js");
const { visibleNoteSql, isVisibleNote } = require("./noteVisibility");
const { app } = require("electron");

const HIDDEN_FREEZE_ALWAYS_EXEMPT = new Set(["combined_into_note_id", "folder_id", "updated_at"]);
const HIDDEN_FREEZE_NULL_ONLY = new Set(["mic_audio_path", "system_audio_path", "meeting_type_id"]);
const HIDDEN_FREEZE_EXEMPT = new Set([...HIDDEN_FREEZE_ALWAYS_EXEMPT, ...HIDDEN_FREEZE_NULL_ONLY]);

// Server-enforced trigger cap (openwhispr-api); enforced here so one oversized
// trigger can't 400 the whole sync batch.
const MAX_SNIPPET_TRIGGER_LENGTH = 100;

const USER_CONTEXT_DDL = `
  CREATE TABLE IF NOT EXISTS user_context (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT '',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`;

const TRANSCRIPT_ORIGIN_SOURCES = new Set([
  "audio:system",
  "first-segment",
  "unanchored",
  "combined",
]);

const SPEAKER_MAPPING_ORIGINS = new Set(["manual", "auto", "unknown", "agent"]);
const MAX_PROFILE_SAMPLES = 20;

function toEmbeddingBlob(embedding) {
  if (Buffer.isBuffer(embedding)) return embedding;
  if (ArrayBuffer.isView(embedding)) {
    return Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength);
  }
  return Buffer.from(Float32Array.from(embedding).buffer);
}

const MAX_NOTE_SUMMARY_LIMIT = 50;
const NOTE_PREVIEW_CHARS = 400;
const NOTE_PREVIEW_SEGMENTS = 20;
const NOTE_SNIPPET_CHARS = 300;
const MAX_STATS_SPEAKERS = 100;
const MAX_NOTE_FIELD_CHARS = 100000;
const MAX_TRANSCRIPT_PAGE = 500;
const MAX_SEGMENT_SEARCH_LIMIT = 50;
const MAX_SEGMENT_CONTEXT = 2;
const MAX_SEGMENT_TEXT_CHARS = 500;
const MIN_RECORDING_MARK_GAP_MS = 10_000;

const TRANSCRIPT_INDEX_TICK_MS = 5000;
const TRANSCRIPT_INDEX_BATCH = 3;
const TRANSCRIPT_INDEX_RECONCILE_BATCH = 25;
const TRANSCRIPT_INDEX_RECONCILE_EVERY_TICKS = 12;

// SQLite's INTEGER affinity stores "not-a-number" verbatim, so an origin arriving through
// an arbitrary update body would read back as authoritative and be wrong.
function isAcceptableNoteValue(field, value) {
  if (value === null) return true;
  if (field === "transcript_origin_ms") return Number.isSafeInteger(value) && value > 0;
  if (field === "transcript_origin_source") return TRANSCRIPT_ORIGIN_SOURCES.has(value);
  if (field === "slice_start_s" || field === "slice_end_s") {
    return Number.isFinite(value) && value >= 0;
  }
  if (field === "split_parent_note_id") return Number.isSafeInteger(value) && value > 0;
  if (field === "audio_duration_seconds") return Number.isFinite(value) && value >= 0;
  if (field === "call_split_dismissed") return value === 0 || value === 1;
  return true;
}

const UTC_SQLITE_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function isUtcSqliteTimestamp(value) {
  if (typeof value !== "string" || !UTC_SQLITE_TIMESTAMP.test(value)) return false;
  const parsed = new Date(`${value.replace(" ", "T")}Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(value.slice(0, 10));
}

// transcript_segment_index.mixed_units is deliberately NOT consulted here. It reports that a
// transcript's RAW timestamps mixed epoch and relative values, but deriveTimestamps has
// already normalised them: an epoch timestamp with no origin yields offset_ms NULL, and with
// an origin both kinds yield ms-from-origin. So `offset_ms IS NOT NULL` already guarantees one
// unit, and gating on the flag instead discarded 28 of 154 measurable hours on a real library
// while changing the result for none of them.
//
// A transcript records only a start offset per segment, never an end, so there is no segment
// length to sum. The gap to the next segment is the only available proxy for "the recording
// was still running here", and it has to be capped: a transcript appended across days
// otherwise reports the whole wall-clock gap as recording time, which is why a plain
// max(offset) - min(offset) is wrong and this is not.
const SEGMENT_GAP_CAP_MS = 60_000;

// An external-content FTS5 table cannot be checked with count(*) -- that proxies to the
// content table and reports a full count for an empty index. Its %_docsize shadow table is
// keyed by the document rowid, so an anti-join against it is the only exact measure of what
// is actually indexed, and it is what both the repair and the reported status use.
//
// Comparing counts instead would let one orphan docsize row offset one genuinely missing
// document: the totals match, the repair never fires, and that row stays unsearchable while
// the status claims the index is ready.
const FTS_REPAIR = {
  notes: {
    table: "notes_fts",
    rebuild: "INSERT INTO notes_fts(notes_fts) VALUES('rebuild')",
    countTotal: "SELECT count(*) AS c FROM notes",
    countMissing:
      "SELECT count(*) AS c FROM notes WHERE id NOT IN (SELECT id FROM notes_fts_docsize)",
    insertMissing: `
      INSERT INTO notes_fts(rowid, title, content, enhanced_content)
      SELECT id, COALESCE(title, ''), COALESCE(content, ''), COALESCE(enhanced_content, '')
      FROM notes
      WHERE id NOT IN (SELECT id FROM notes_fts_docsize)
    `,
  },
  // content_rowid is the implicit rowid here, not an INTEGER PRIMARY KEY, so the anti-join
  // keys on s.rowid rather than an id column.
  transcriptSegments: {
    table: "transcript_segments_fts",
    rebuild: "INSERT INTO transcript_segments_fts(transcript_segments_fts) VALUES('rebuild')",
    countTotal: "SELECT count(*) AS c FROM transcript_segments",
    countMissing:
      "SELECT count(*) AS c FROM transcript_segments s WHERE s.rowid NOT IN (SELECT id FROM transcript_segments_fts_docsize)",
    insertMissing: `
      INSERT INTO transcript_segments_fts(rowid, text, speaker_name)
      SELECT s.rowid, s.text, s.speaker_name
      FROM transcript_segments s
      WHERE s.rowid NOT IN (SELECT id FROM transcript_segments_fts_docsize)
    `,
  },
  transcriptions: {
    table: "transcriptions_fts",
    rebuild: "INSERT INTO transcriptions_fts(transcriptions_fts) VALUES('rebuild')",
    countTotal: "SELECT count(*) AS c FROM transcriptions",
    countMissing:
      "SELECT count(*) AS c FROM transcriptions WHERE id NOT IN (SELECT id FROM transcriptions_fts_docsize)",
    insertMissing: `
      INSERT INTO transcriptions_fts(rowid, text, raw_text)
      SELECT id, COALESCE(text, ''), COALESCE(raw_text, '')
      FROM transcriptions
      WHERE id NOT IN (SELECT id FROM transcriptions_fts_docsize)
    `,
  },
};

class DatabaseManager {
  constructor() {
    this.db = null;
    this._dirtyTranscriptNotes = new Set();
    this._transcriptIndexTimer = null;
    this._transcriptIndexCursor = 0;
    this._transcriptIndexTickCount = 0;
    this._speakerLabelListeners = new Set();
    this._pendingLabelEmits = new Set();
    this.initDatabase();
  }

  _markTranscriptDirty(id) {
    if (id == null) return;
    this._dirtyTranscriptNotes.add(Number(id));
  }

  initDatabase() {
    try {
      const dbFileName =
        process.env.NODE_ENV === "development" ? "transcriptions-dev.db" : "transcriptions.db";

      const dbPath = path.join(app.getPath("userData"), dbFileName);

      this.db = new Database(dbPath);
      this.db.pragma("journal_mode = WAL");
      this.db.exec("DROP TRIGGER IF EXISTS notes_hidden_frozen");

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS transcriptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          text TEXT NOT NULL,
          timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Audio retention columns
      try {
        this.db.exec("ALTER TABLE transcriptions ADD COLUMN raw_text TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE transcriptions ADD COLUMN has_audio INTEGER NOT NULL DEFAULT 0");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE transcriptions ADD COLUMN audio_duration_ms INTEGER");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE transcriptions ADD COLUMN provider TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE transcriptions ADD COLUMN model TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec(
          "ALTER TABLE transcriptions ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'"
        );
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE transcriptions ADD COLUMN error_message TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE transcriptions ADD COLUMN error_code TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS custom_dictionary (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          word TEXT NOT NULL UNIQUE,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS snippets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          trigger TEXT NOT NULL,
          replacement TEXT NOT NULL,
          client_snippet_id TEXT,
          deleted_at TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL DEFAULT 'Untitled Note',
          content TEXT NOT NULL DEFAULT '',
          note_type TEXT NOT NULL DEFAULT 'personal',
          source_file TEXT,
          audio_duration_seconds REAL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN enhanced_content TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN enhancement_prompt TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN enhanced_at_content_hash TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN enhanced_generated_hash TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN enhanced_speaker_names TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN title_generated_hash TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
          title,
          content,
          enhanced_content,
          content='notes',
          content_rowid='id'
        )
      `);

      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS notes_fts_insert AFTER INSERT ON notes BEGIN
          INSERT INTO notes_fts(rowid, title, content, enhanced_content)
          VALUES (new.id, new.title, new.content, new.enhanced_content);
        END
      `);

      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS notes_fts_update AFTER UPDATE ON notes BEGIN
          INSERT INTO notes_fts(notes_fts, rowid, title, content, enhanced_content)
          VALUES ('delete', old.id, old.title, old.content, old.enhanced_content);
          INSERT INTO notes_fts(rowid, title, content, enhanced_content)
          VALUES (new.id, new.title, new.content, new.enhanced_content);
        END
      `);

      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS notes_fts_delete AFTER DELETE ON notes BEGIN
          INSERT INTO notes_fts(notes_fts, rowid, title, content, enhanced_content)
          VALUES ('delete', old.id, old.title, old.content, old.enhanced_content);
        END
      `);

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS schema_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      this.db.exec(USER_CONTEXT_DDL);

      this._repairFtsIndex(FTS_REPAIR.notes);

      // Until this release the backfill above was an unconditional INSERT OR IGNORE. On an
      // external-content table that conflicts on %_docsize.id, so it kept one docsize row per
      // note while appending a fresh copy of every posting on each launch. The anti-join
      // therefore reports nothing missing on an existing install, and the inflated term
      // frequencies skew bm25 enough to reorder results. One rebuild clears them.
      this._runOnce("notes_fts_rebuilt", () => this.db.exec(FTS_REPAIR.notes.rebuild));

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS folders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          is_default INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      const folderCount = this.db.prepare("SELECT COUNT(*) as count FROM folders").get();
      if (folderCount.count === 0) {
        const seedFolder = this.db.prepare(
          "INSERT INTO folders (name, is_default, sort_order) VALUES (?, 1, ?)"
        );
        seedFolder.run("Personal", 0);
        seedFolder.run("Meetings", 1);
        seedFolder.run("Videos", 2);
      }

      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN folder_id INTEGER REFERENCES folders(id)");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      const personalFolder = this.db
        .prepare("SELECT id FROM folders WHERE name = 'Personal' AND is_default = 1")
        .get();
      if (personalFolder) {
        this.db
          .prepare("UPDATE notes SET folder_id = ? WHERE folder_id IS NULL")
          .run(personalFolder.id);
      }

      // One-time seed (user_version 1): a pre-existing user-created "Videos"
      // folder stays untouched (never promoted to default); URL downloads route
      // to it by name. Guarded so a later delete/rename doesn't resurrect it as
      // an undeletable default on the next launch.
      if (this.db.pragma("user_version", { simple: true }) < 1) {
        const videosFolder = this.db.prepare("SELECT id FROM folders WHERE name = 'Videos'").get();
        if (!videosFolder) {
          const maxOrder = this.db.prepare("SELECT MAX(sort_order) as m FROM folders").get();
          this.db
            .prepare(
              "INSERT OR IGNORE INTO folders (name, is_default, sort_order) VALUES ('Videos', 1, ?)"
            )
            .run((maxOrder?.m ?? 1) + 1);
        }
        this.db.pragma("user_version = 1");
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS actions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          prompt TEXT NOT NULL,
          icon TEXT NOT NULL DEFAULT 'sparkles',
          is_builtin INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      try {
        this.db.exec("ALTER TABLE actions ADD COLUMN translation_key TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS agent_conversations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL DEFAULT 'Untitled',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS agent_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          conversation_id INTEGER NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
          content TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_agent_messages_conversation ON agent_messages(conversation_id)"
      );

      try {
        this.db.exec("ALTER TABLE agent_messages ADD COLUMN metadata TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE agent_conversations ADD COLUMN archived_at DATETIME");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE agent_conversations ADD COLUMN note_id INTEGER");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_agent_conversations_note ON agent_conversations(note_id)"
      );

      const actionCount = this.db.prepare("SELECT COUNT(*) as count FROM actions").get();
      if (actionCount.count === 0) {
        this.db
          .prepare(
            "INSERT INTO actions (name, description, prompt, icon, is_builtin, sort_order, translation_key) VALUES (?, ?, ?, ?, 1, 0, ?)"
          )
          .run(
            "Generate Notes",
            "Clean up, structure, and enhance your notes",
            "Transform the provided content into clean, well-structured notes in markdown. Preserve the user's intent and all substantive information. Remove filler, small talk, false starts, and redundant content. For personal notes, improve grammar and structure for readability. For meeting transcripts, extract key discussion points, decisions, action items, and follow-ups.",
            "sparkles",
            "notes.actions.builtin.generateNotes"
          );
      }

      // Migrate built-in action to "Generate Notes"
      this.db
        .prepare(
          "UPDATE actions SET name = ?, description = ?, prompt = ?, translation_key = ? WHERE is_builtin = 1 AND translation_key != ?"
        )
        .run(
          "Generate Notes",
          "Clean up, structure, and enhance your notes",
          "Transform the provided content into clean, well-structured notes in markdown. Preserve the user's intent and all substantive information. Remove filler, small talk, false starts, and redundant content. For personal notes, improve grammar and structure for readability. For meeting transcripts, extract key discussion points, decisions, action items, and follow-ups.",
          "notes.actions.builtin.generateNotes",
          "notes.actions.builtin.generateNotes"
        );

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS google_calendar_tokens (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          google_email TEXT NOT NULL UNIQUE,
          access_token TEXT NOT NULL,
          refresh_token TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          scope TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Migration: add UNIQUE constraint to google_email if table already existed without it
      try {
        const tableInfo = this.db.pragma("index_list('google_calendar_tokens')");
        const hasUniqueEmail = tableInfo.some((idx) => {
          if (!idx.unique) return false;
          const cols = this.db.pragma(`index_info('${idx.name}')`);
          return cols.length === 1 && cols[0].name === "google_email";
        });
        if (!hasUniqueEmail) {
          this.db.exec(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_google_calendar_tokens_email ON google_calendar_tokens(google_email)"
          );
        }
      } catch (err) {
        debugLogger.error(
          "Migration: google_email unique index",
          { error: err.message },
          "database"
        );
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS google_calendars (
          id TEXT PRIMARY KEY,
          summary TEXT NOT NULL,
          description TEXT,
          background_color TEXT,
          is_selected INTEGER NOT NULL DEFAULT 1,
          sync_token TEXT,
          account_email TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      try {
        this.db.exec("ALTER TABLE google_calendars ADD COLUMN account_email TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      try {
        this.db.exec(
          "ALTER TABLE google_calendars ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0"
        );
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS calendar_events (
          id TEXT PRIMARY KEY,
          calendar_id TEXT NOT NULL,
          summary TEXT,
          start_time TEXT NOT NULL,
          end_time TEXT NOT NULL,
          is_all_day INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'confirmed',
          hangout_link TEXT,
          conference_data TEXT,
          organizer_email TEXT,
          attendees_count INTEGER DEFAULT 0,
          synced_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN transcript TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN calendar_event_id TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      try {
        this.db.exec("ALTER TABLE calendar_events ADD COLUMN attendees TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN participants TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN diarization_enabled INTEGER");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN expected_speaker_count INTEGER");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS contacts (
          email TEXT PRIMARY KEY,
          display_name TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS speaker_profiles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          display_name TEXT NOT NULL,
          email TEXT,
          embedding BLOB NOT NULL,
          sample_count INTEGER DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS speaker_mappings (
          note_id INTEGER NOT NULL,
          speaker_id TEXT NOT NULL,
          profile_id INTEGER,
          display_name TEXT NOT NULL,
          PRIMARY KEY (note_id, speaker_id),
          FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE,
          FOREIGN KEY (profile_id) REFERENCES speaker_profiles(id) ON DELETE SET NULL
        )
      `);

      try {
        this.db.exec(
          "ALTER TABLE speaker_mappings ADD COLUMN origin TEXT NOT NULL DEFAULT 'unknown'"
        );
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE speaker_mappings ADD COLUMN confidence REAL");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS note_speaker_embeddings (
          note_id INTEGER NOT NULL,
          speaker_id TEXT NOT NULL,
          embedding BLOB NOT NULL,
          PRIMARY KEY (note_id, speaker_id),
          FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
        )
      `);

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS speaker_profile_samples (
          id INTEGER PRIMARY KEY,
          profile_id INTEGER NOT NULL REFERENCES speaker_profiles(id) ON DELETE CASCADE,
          embedding BLOB NOT NULL,
          duration_s REAL NOT NULL,
          note_id INTEGER,
          speaker_id TEXT,
          model_id TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_speaker_profile_samples_profile ON speaker_profile_samples(profile_id)"
      );

      try {
        this.db.exec("ALTER TABLE speaker_profiles ADD COLUMN model_id TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE speaker_profiles ADD COLUMN total_speech_s REAL");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE note_speaker_embeddings ADD COLUMN model_id TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE note_speaker_embeddings ADD COLUMN speech_s REAL");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      this._runOnce("voiceprints_wespeaker_resnet293", () =>
        this.db.transaction(() => {
          this.db.exec("DELETE FROM speaker_profile_samples");
          this.db.exec("DELETE FROM speaker_profiles");
          this.db.exec("DELETE FROM note_speaker_embeddings");
        })()
      );

      // Sync columns for notes
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN client_note_id TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN deleted_at TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN mic_audio_path TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN system_audio_path TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN retranscribe_outcome TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN transcript_origin_ms INTEGER");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN transcript_origin_source TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN split_parent_note_id INTEGER");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN slice_start_s REAL");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN slice_end_s REAL");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN call_split_dismissed INTEGER");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE notes ADD COLUMN recording_marks TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec(
          "ALTER TABLE notes ADD COLUMN combined_into_note_id INTEGER REFERENCES notes(id) ON DELETE SET NULL"
        );
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_notes_combined_into ON notes(combined_into_note_id) WHERE combined_into_note_id IS NOT NULL"
      );
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS note_combine_members (
          source_note_id INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
          combined_note_id INTEGER NOT NULL,
          ordinal INTEGER NOT NULL,
          hidden_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Sync columns for folders
      try {
        this.db.exec("ALTER TABLE folders ADD COLUMN client_folder_id TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE folders ADD COLUMN deleted_at TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE folders ADD COLUMN updated_at DATETIME");
        this.db.exec("UPDATE folders SET updated_at = created_at WHERE updated_at IS NULL");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      // Sync columns for agent_conversations
      try {
        this.db.exec("ALTER TABLE agent_conversations ADD COLUMN client_conversation_id TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE agent_conversations ADD COLUMN deleted_at TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      // Sync columns for transcriptions
      try {
        this.db.exec("ALTER TABLE transcriptions ADD COLUMN client_transcription_id TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE transcriptions ADD COLUMN deleted_at TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      // Sync columns for custom_dictionary
      try {
        this.db.exec("ALTER TABLE custom_dictionary ADD COLUMN client_dict_id TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec(
          "ALTER TABLE custom_dictionary ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'"
        );
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE custom_dictionary ADD COLUMN deleted_at TEXT");
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }
      try {
        this.db.exec("ALTER TABLE custom_dictionary ADD COLUMN updated_at DATETIME");
        this.db.exec(
          "UPDATE custom_dictionary SET updated_at = created_at WHERE updated_at IS NULL"
        );
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      // Backfill client IDs for existing rows
      const syncTables = [
        { table: "notes", col: "client_note_id" },
        { table: "folders", col: "client_folder_id" },
        { table: "agent_conversations", col: "client_conversation_id" },
        { table: "transcriptions", col: "client_transcription_id" },
        { table: "custom_dictionary", col: "client_dict_id" },
        { table: "snippets", col: "client_snippet_id" },
      ];
      for (const { table, col } of syncTables) {
        const rows = this.db.prepare(`SELECT id FROM ${table} WHERE ${col} IS NULL`).all();
        const stmt = this.db.prepare(`UPDATE ${table} SET ${col} = ? WHERE id = ?`);
        for (const row of rows) {
          stmt.run(randomUUID(), row.id);
        }
      }

      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_client_note_id ON notes(client_note_id)"
      );
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_client_folder_id ON folders(client_folder_id)"
      );
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_client_id ON agent_conversations(client_conversation_id)"
      );
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_transcriptions_client_id ON transcriptions(client_transcription_id)"
      );
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_dictionary_client_id ON custom_dictionary(client_dict_id)"
      );
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_snippets_client_id ON snippets(client_snippet_id) WHERE client_snippet_id IS NOT NULL"
      );
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_snippets_trigger_lower_active ON snippets(lower(trigger)) WHERE deleted_at IS NULL"
      );
      this._dropCloudSyncColumns();
      this._purgeTombstones();
      this._startupCombineRestores = this.reconcileCombineMembers().restoredNoteIds;

      // Meeting types table
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS meeting_types (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          template TEXT NOT NULL DEFAULT '',
          is_builtin INTEGER NOT NULL DEFAULT 0,
          keyword_rules TEXT DEFAULT '[]',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add meeting_type_id to notes
      try {
        this.db.exec(
          "ALTER TABLE notes ADD COLUMN meeting_type_id INTEGER REFERENCES meeting_types(id)"
        );
      } catch (err) {
        if (!err.message.includes("duplicate column")) throw err;
      }

      // Background jobs survive a quit. Everything the queue held used to live
      // in memory, so quitting with work pending lost it with nothing recorded
      // and no retry -- which is why meetings ended up with a transcript and no
      // notes, silently.
      //
      // job_key is UNIQUE because the keys already identify one unit of work per
      // note ("post-call-12"). Enqueuing the same key twice used to run the
      // pipeline twice; now it does not.
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_key TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL,
          payload TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, id)");

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS transcript_segments (
          note_id INTEGER NOT NULL,
          seq INTEGER NOT NULL,
          speaker_id TEXT,
          speaker_name TEXT,
          text TEXT NOT NULL,
          offset_ms INTEGER,
          started_at_ms INTEGER,
          timestamp_kind TEXT NOT NULL DEFAULT 'unknown',
          PRIMARY KEY (note_id, seq),
          FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
        )
      `);

      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_transcript_segments_speaker ON transcript_segments(speaker_name)"
      );

      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_transcript_segments_note_offset ON transcript_segments(note_id, seq, offset_ms)"
      );
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS transcript_segments_fts USING fts5(
          text,
          speaker_name,
          content='transcript_segments',
          content_rowid='rowid'
        )
      `);

      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS transcript_segments_fts_insert
        AFTER INSERT ON transcript_segments BEGIN
          INSERT INTO transcript_segments_fts(rowid, text, speaker_name)
          VALUES (new.rowid, new.text, new.speaker_name);
        END
      `);

      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS transcript_segments_fts_update
        AFTER UPDATE OF text, speaker_name ON transcript_segments BEGIN
          INSERT INTO transcript_segments_fts(transcript_segments_fts, rowid, text, speaker_name)
          VALUES ('delete', old.rowid, old.text, old.speaker_name);
          INSERT INTO transcript_segments_fts(rowid, text, speaker_name)
          VALUES (new.rowid, new.text, new.speaker_name);
        END
      `);

      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS transcript_segments_fts_delete
        AFTER DELETE ON transcript_segments BEGIN
          INSERT INTO transcript_segments_fts(transcript_segments_fts, rowid, text, speaker_name)
          VALUES ('delete', old.rowid, old.text, old.speaker_name);
        END
      `);

      this._repairFtsIndex(FTS_REPAIR.transcriptSegments);

      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS transcriptions_fts USING fts5(
          text,
          raw_text,
          content='transcriptions',
          content_rowid='id'
        )
      `);

      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS transcriptions_fts_insert
        AFTER INSERT ON transcriptions BEGIN
          INSERT INTO transcriptions_fts(rowid, text, raw_text)
          VALUES (new.id, new.text, new.raw_text);
        END
      `);

      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS transcriptions_fts_update
        AFTER UPDATE OF text, raw_text ON transcriptions BEGIN
          INSERT INTO transcriptions_fts(transcriptions_fts, rowid, text, raw_text)
          VALUES ('delete', old.id, old.text, old.raw_text);
          INSERT INTO transcriptions_fts(rowid, text, raw_text)
          VALUES (new.id, new.text, new.raw_text);
        END
      `);

      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS transcriptions_fts_delete
        AFTER DELETE ON transcriptions BEGIN
          INSERT INTO transcriptions_fts(transcriptions_fts, rowid, text, raw_text)
          VALUES ('delete', old.id, old.text, old.raw_text);
        END
      `);

      this._repairFtsIndex(FTS_REPAIR.transcriptions);

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS transcript_segment_index (
          note_id INTEGER PRIMARY KEY,
          transcript_hash TEXT NOT NULL,
          segment_count INTEGER NOT NULL,
          mixed_units INTEGER NOT NULL DEFAULT 0,
          indexed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
        )
      `);

      // Seed built-in meeting types
      const { seedMeetingTypes } = require("./meetingTypesData");
      const upgradedMeetingTypes = seedMeetingTypes(this.db);
      if (upgradedMeetingTypes > 0) {
        debugLogger.info(
          "Upgraded built-in meeting types",
          { count: upgradedMeetingTypes },
          "database"
        );
      }

      this._installHiddenFreeze();

      return true;
    } catch (error) {
      debugLogger.error("Database initialization failed", { error: error.message }, "database");
      throw error;
    }
  }

  // Drops the leftover cloud-sync columns from databases created before the
  // hosted backend was removed. Each failure is non-fatal: an undropped column
  // is inert because nothing reads it.
  //
  // They are counted and reported together at the end, though. Logged one at a
  // time and never totalled, a database where EVERY drop failed looked exactly
  // like one where the work was already done -- both produce a launch that
  // carries on and says nothing about the outcome.
  _dropCloudSyncColumns() {
    const failures = [];
    const tables = [
      "transcriptions",
      "custom_dictionary",
      "snippets",
      "notes",
      "folders",
      "agent_conversations",
    ];

    // An index over a column blocks DROP COLUMN, so clear those first.
    const blocking = this.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND (sql LIKE '%cloud_id%' OR sql LIKE '%sync_status%')"
      )
      .all();
    for (const index of blocking) {
      try {
        this.db.exec(`DROP INDEX IF EXISTS "${index.name}"`);
      } catch (error) {
        failures.push({ target: `index ${index.name}`, error: error.message });
        debugLogger.error(
          "Failed to drop cloud sync index",
          { index: index.name, error: error.message },
          "database"
        );
      }
    }

    for (const table of tables) {
      const existing = new Set(
        this.db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((column) => column.name)
      );
      for (const column of ["cloud_id", "sync_status"]) {
        if (!existing.has(column)) continue;
        try {
          this.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
        } catch (error) {
          failures.push({ target: `${table}.${column}`, error: error.message });
          debugLogger.error(
            "Failed to drop cloud sync column",
            { table, column, error: error.message },
            "database"
          );
        }
      }
    }

    if (failures.length > 0) {
      debugLogger.warn(
        "Some cloud sync columns could not be dropped",
        {
          count: failures.length,
          targets: failures.map((failure) => failure.target),
        },
        "database"
      );
    }

    return failures;
  }

  // Drains rows that the pre-removal cloud code soft-deleted. The cloud was the
  // only thing that ever drained them, so without this they stay hidden forever.
  // Failure is non-fatal: an undrained tombstone is invisible, not harmful.
  _purgeTombstones() {
    const tables = [
      "notes",
      "agent_conversations",
      "transcriptions",
      "folders",
      "snippets",
      "custom_dictionary",
    ];

    for (const table of tables) {
      const columns = new Set(
        this.db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((column) => column.name)
      );
      if (!columns.has("deleted_at")) continue;
      try {
        const { changes } = this.db
          .prepare(`DELETE FROM ${table} WHERE deleted_at IS NOT NULL`)
          .run();
        if (changes > 0) {
          debugLogger.info("Purged tombstoned rows", { table, count: changes }, "database");
        }
      } catch (error) {
        debugLogger.error(
          "Failed to purge tombstoned rows",
          { table, error: error.message },
          "database"
        );
      }
    }
  }

  saveTranscription(
    text,
    rawText = null,
    {
      status = "completed",
      errorMessage = null,
      errorCode = null,
      clientTranscriptionId = randomUUID(),
    } = {}
  ) {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      const stmt = this.db.prepare(
        "INSERT INTO transcriptions (text, raw_text, status, error_message, error_code, client_transcription_id) VALUES (?, ?, ?, ?, ?, ?)"
      );
      const result = stmt.run(
        text,
        rawText,
        status,
        errorMessage,
        errorCode,
        clientTranscriptionId
      );

      const fetchStmt = this.db.prepare("SELECT * FROM transcriptions WHERE id = ?");
      const transcription = fetchStmt.get(result.lastInsertRowid);

      return { id: result.lastInsertRowid, success: true, transcription };
    } catch (error) {
      debugLogger.error("Error saving transcription", { error: error.message }, "database");
      throw error;
    }
  }

  getTranscriptions(limit = 50, { includeDiscarded = false } = {}) {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      const statusFilter = includeDiscarded ? "" : " AND status != 'discarded'";
      const stmt = this.db.prepare(
        `SELECT * FROM transcriptions WHERE deleted_at IS NULL${statusFilter} ORDER BY timestamp DESC LIMIT ?`
      );
      const transcriptions = stmt.all(limit);
      return transcriptions;
    } catch (error) {
      debugLogger.error("Error getting transcriptions", { error: error.message }, "database");
      throw error;
    }
  }

  clearTranscriptions() {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      const result = this.db.prepare("DELETE FROM transcriptions").run();
      return { cleared: result.changes, success: true };
    } catch (error) {
      debugLogger.error("Error clearing transcriptions", { error: error.message }, "database");
      throw error;
    }
  }

  deleteTranscription(id) {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      const row = this.db.prepare("SELECT deleted_at FROM transcriptions WHERE id = ?").get(id);
      if (!row || row.deleted_at) return { success: false, id };
      const result = this.db.prepare("DELETE FROM transcriptions WHERE id = ?").run(id);
      return { success: result.changes > 0, id };
    } catch (error) {
      debugLogger.error("Error deleting transcription", { error: error.message }, "database");
      throw error;
    }
  }

  updateTranscriptionAudio(id, { hasAudio, audioDurationMs, provider, model }) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const stmt = this.db.prepare(
        "UPDATE transcriptions SET has_audio = ?, audio_duration_ms = ?, provider = ?, model = ? WHERE id = ?"
      );
      stmt.run(hasAudio, audioDurationMs, provider, model, id);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error updating transcription audio", { error: error.message }, "database");
      throw error;
    }
  }

  updateTranscriptionText(id, text, rawText) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const stmt = this.db.prepare("UPDATE transcriptions SET text = ?, raw_text = ? WHERE id = ?");
      stmt.run(text, rawText, id);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error updating transcription text", { error: error.message }, "database");
      throw error;
    }
  }

  updateTranscriptionStatus(id, status, errorMessage = null, errorCode = null) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const stmt = this.db.prepare(
        "UPDATE transcriptions SET status = ?, error_message = ?, error_code = ? WHERE id = ?"
      );
      stmt.run(status, errorMessage, errorCode, id);
      return { success: true };
    } catch (error) {
      debugLogger.error(
        "Error updating transcription status",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  getTranscriptionById(id) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const stmt = this.db.prepare("SELECT * FROM transcriptions WHERE id = ?");
      return stmt.get(id) || null;
    } catch (error) {
      debugLogger.error("Error getting transcription by id", { error: error.message }, "database");
      throw error;
    }
  }

  clearAudioFlags(ids) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      if (!ids || ids.length === 0) return { success: true };
      const transaction = this.db.transaction((idList) => {
        const stmt = this.db.prepare("UPDATE transcriptions SET has_audio = 0 WHERE id = ?");
        for (const id of idList) {
          stmt.run(id);
        }
      });
      transaction(ids);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error clearing audio flags", { error: error.message }, "database");
      throw error;
    }
  }

  getUserContext() {
    if (!this.db) {
      throw new Error("Database not initialized");
    }
    const rows = this.db.prepare("SELECT key, value FROM user_context").all();
    const stored = new Map(rows.map((row) => [row.key, row.value]));
    return { general: stored.get("general") ?? "", dictation: stored.get("dictation") ?? "" };
  }

  setUserContext(patch) {
    if (!this.db) {
      throw new Error("Database not initialized");
    }
    const entries = Object.entries(patch || {});
    for (const [key] of entries) {
      if (key !== "general" && key !== "dictation") {
        throw new Error(`unknown user context key: ${key}`);
      }
    }
    const upsert = this.db.prepare(
      "INSERT INTO user_context (key, value, updated_at) VALUES (?, ?, datetime('now')) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
    );
    const write = this.db.transaction((rows) => {
      for (const [key, value] of rows) upsert.run(key, value);
    });
    write(entries.map(([key, value]) => [key, normalizeUserContext(value, key)]));
    return this.getUserContext();
  }

  getDictionary() {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      const rows = this.db
        .prepare("SELECT word FROM custom_dictionary WHERE deleted_at IS NULL ORDER BY id ASC")
        .all();
      return rows.map((row) => row.word);
    } catch (error) {
      debugLogger.error("Error getting dictionary", { error: error.message }, "database");
      throw error;
    }
  }

  addDictionaryWords(words) {
    if (!Array.isArray(words)) {
      throw new Error("words must be an array");
    }
    const existing = this.getDictionary();
    const seen = new Set(existing.map((word) => word.toLowerCase()));
    const union = [...existing];
    for (const raw of words) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      union.push(trimmed);
    }
    this.setDictionary(union, "agent");
    return this.getDictionary();
  }

  // Diff-based update so unchanged rows keep their source and created_at.
  // `sourceForNewWords` tags additions ('manual' for user-typed, 'learned' for auto-learn,
  // 'agent' for an MCP client).
  setDictionary(words, sourceForNewWords = "manual") {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      // Dedupe input by lower(word), keeping the first occurrence's casing, so
      // the diff loop sees at most one incoming entry per word.
      const incomingByLower = new Map();
      for (const raw of Array.isArray(words) ? words : []) {
        if (typeof raw !== "string") continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const lower = trimmed.toLowerCase();
        if (!incomingByLower.has(lower)) incomingByLower.set(lower, trimmed);
      }
      const cleaned = Array.from(incomingByLower.values());
      const incomingLower = new Set(incomingByLower.keys());

      const existingRows = this.db
        .prepare("SELECT id, word, source, deleted_at FROM custom_dictionary")
        .all();
      const existingByLower = new Map(existingRows.map((r) => [r.word.toLowerCase(), r]));

      const hardDelete = this.db.prepare("DELETE FROM custom_dictionary WHERE id = ?");
      const restore = this.db.prepare(
        "UPDATE custom_dictionary SET deleted_at = NULL, source = CASE WHEN source = 'learned' AND ? = 'manual' THEN 'manual' ELSE source END, word = ?, updated_at = datetime('now') WHERE id = ?"
      );
      const promoteSource = this.db.prepare(
        "UPDATE custom_dictionary SET word = ?, source = 'manual', updated_at = datetime('now') WHERE id = ? AND source = 'learned'"
      );
      // Updates word casing on an active row (guarded on word != ? so an
      // unchanged row stays untouched and keeps its updated_at).
      const updateWord = this.db.prepare(
        "UPDATE custom_dictionary SET word = ?, updated_at = datetime('now') WHERE id = ? AND word != ?"
      );
      // INSERT OR IGNORE in case a legacy case-variant row collides on the
      // case-sensitive UNIQUE(word) that existingByLower didn't catch.
      const insert = this.db.prepare(
        "INSERT OR IGNORE INTO custom_dictionary (word, source, client_dict_id, updated_at) VALUES (?, ?, ?, datetime('now'))"
      );

      this.db.transaction(() => {
        for (const existing of existingRows) {
          if (incomingLower.has(existing.word.toLowerCase())) continue;
          if (existing.deleted_at) continue;
          hardDelete.run(existing.id);
        }
        for (const word of cleaned) {
          const existing = existingByLower.get(word.toLowerCase());
          if (existing) {
            if (existing.deleted_at) {
              restore.run(sourceForNewWords, word, existing.id);
            } else if (sourceForNewWords === "manual" && existing.source === "learned") {
              promoteSource.run(word, existing.id);
            } else {
              updateWord.run(word, existing.id, word);
            }
            continue;
          }
          insert.run(word, sourceForNewWords, randomUUID());
        }
      })();

      return { success: true };
    } catch (error) {
      debugLogger.error("Error setting dictionary", { error: error.message }, "database");
      throw error;
    }
  }

  getSnippets() {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      return this.db
        .prepare(
          "SELECT trigger, replacement FROM snippets WHERE deleted_at IS NULL ORDER BY id ASC"
        )
        .all();
    } catch (error) {
      debugLogger.error("Error getting snippets", { error: error.message }, "database");
      throw error;
    }
  }

  setSnippets(snippets) {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }

      const incomingByLower = new Map();
      for (const raw of Array.isArray(snippets) ? snippets : []) {
        if (!raw || typeof raw !== "object") continue;
        const trigger = typeof raw.trigger === "string" ? raw.trigger.trim() : "";
        const replacement = typeof raw.replacement === "string" ? raw.replacement.trim() : "";
        if (!trigger || !replacement) continue;
        if (trigger.length > MAX_SNIPPET_TRIGGER_LENGTH) continue;
        const lower = trigger.toLowerCase();
        if (!incomingByLower.has(lower)) incomingByLower.set(lower, { trigger, replacement });
      }
      const cleaned = Array.from(incomingByLower.values());
      const incomingLower = new Set(incomingByLower.keys());

      const existingRows = this.db.prepare("SELECT * FROM snippets").all();
      const existingByLower = new Map();
      for (const row of existingRows) {
        const lower = row.trigger.toLowerCase();
        const current = existingByLower.get(lower);
        if (!current || (current.deleted_at && !row.deleted_at)) existingByLower.set(lower, row);
      }

      const hardDelete = this.db.prepare("DELETE FROM snippets WHERE id = ?");
      const restore = this.db.prepare(
        "UPDATE snippets SET deleted_at = NULL, trigger = ?, replacement = ?, updated_at = datetime('now') WHERE id = ?"
      );
      const updateActive = this.db.prepare(
        "UPDATE snippets SET trigger = ?, replacement = ?, updated_at = datetime('now') WHERE id = ? AND (trigger != ? OR replacement != ?)"
      );
      const insert = this.db.prepare(
        "INSERT OR IGNORE INTO snippets (trigger, replacement, client_snippet_id, updated_at) VALUES (?, ?, ?, datetime('now'))"
      );

      this.db.transaction(() => {
        for (const existing of existingRows) {
          if (incomingLower.has(existing.trigger.toLowerCase())) continue;
          if (existing.deleted_at) continue;
          hardDelete.run(existing.id);
        }

        for (const snippet of cleaned) {
          const existing = existingByLower.get(snippet.trigger.toLowerCase());
          if (existing) {
            if (existing.deleted_at) {
              restore.run(snippet.trigger, snippet.replacement, existing.id);
            } else {
              updateActive.run(
                snippet.trigger,
                snippet.replacement,
                existing.id,
                snippet.trigger,
                snippet.replacement
              );
            }
            continue;
          }
          insert.run(snippet.trigger, snippet.replacement, randomUUID());
        }
      })();

      return { success: true };
    } catch (error) {
      debugLogger.error("Error setting snippets", { error: error.message }, "database");
      throw error;
    }
  }

  saveNote(
    title,
    content,
    noteType = "personal",
    sourceFile = null,
    audioDuration = null,
    folderId = null
  ) {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      if (!folderId) {
        const defaultFolderName = noteType === "meeting" ? "Meetings" : "Personal";
        const defaultFolder = this.db
          .prepare("SELECT id FROM folders WHERE name = ? AND is_default = 1")
          .get(defaultFolderName);
        folderId = defaultFolder?.id || null;
      }
      const clientNoteId = randomUUID();
      const stmt = this.db.prepare(
        "INSERT INTO notes (title, content, note_type, source_file, audio_duration_seconds, folder_id, client_note_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
      );
      const result = stmt.run(
        title,
        content,
        noteType,
        sourceFile,
        audioDuration,
        folderId,
        clientNoteId
      );

      const fetchStmt = this.db.prepare("SELECT * FROM notes WHERE id = ?");
      const note = fetchStmt.get(result.lastInsertRowid);

      return { success: true, note };
    } catch (error) {
      debugLogger.error("Error saving note", { error: error.message }, "notes");
      throw error;
    }
  }

  getNote(id) {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      const stmt = this.db.prepare("SELECT * FROM notes WHERE id = ?");
      return stmt.get(id) || null;
    } catch (error) {
      debugLogger.error("Error getting note", { error: error.message }, "notes");
      throw error;
    }
  }

  getNotes(noteType = null, limit = 100, folderId = null) {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      const conditions = [];
      const params = [];
      if (noteType) {
        conditions.push("note_type = ?");
        params.push(noteType);
      }
      if (folderId) {
        conditions.push("folder_id = ?");
        params.push(folderId);
      }
      const stmt = this.db.prepare(
        `SELECT * FROM notes WHERE ${[visibleNoteSql(), ...conditions].join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`
      );
      params.push(limit);
      return stmt.all(...params);
    } catch (error) {
      debugLogger.error("Error getting notes", { error: error.message }, "notes");
      throw error;
    }
  }

  listNotesMissingTranscriptOrigin() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          `SELECT id, transcript FROM notes
             WHERE ${visibleNoteSql()}
               AND transcript IS NOT NULL
               AND transcript_origin_ms IS NULL
               AND transcript_origin_source IS NULL
             ORDER BY id ASC`
        )
        .all();
    } catch (error) {
      debugLogger.error(
        "Error listing notes missing a transcript origin",
        { error: error.message },
        "notes"
      );
      throw error;
    }
  }

  setTranscriptOriginKeepingUpdatedAt(id, originMs, source) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const info = this.db
        .prepare(
          "UPDATE notes SET transcript_origin_ms = ?, transcript_origin_source = ? WHERE id = ?"
        )
        .run(originMs, source, id);
      if (info.changes === 0) return { success: false };
      this._markTranscriptDirty(id);
      return { success: true, note: this.db.prepare("SELECT * FROM notes WHERE id = ?").get(id) };
    } catch (error) {
      debugLogger.error(
        "Error recording a transcript origin",
        { noteId: id, error: error.message },
        "notes"
      );
      throw error;
    }
  }

  startTranscriptSegmentIndexer() {
    if (this._transcriptIndexTimer) return;
    this._transcriptIndexTimer = setInterval(() => {
      this._transcriptIndexTick();
    }, TRANSCRIPT_INDEX_TICK_MS);
    this._transcriptIndexTimer.unref?.();
  }

  _transcriptIndexTick() {
    const drained = this._drainDirtyTranscriptNotes();
    if (drained > 0) return drained;

    this._transcriptIndexTickCount += 1;
    if (this._transcriptIndexTickCount % TRANSCRIPT_INDEX_RECONCILE_EVERY_TICKS !== 0) return 0;

    return this.reconcileTranscriptSegments();
  }

  stopTranscriptSegmentIndexer() {
    if (!this._transcriptIndexTimer) return;
    clearInterval(this._transcriptIndexTimer);
    this._transcriptIndexTimer = null;
  }

  _transcriptIndexIsUsable() {
    if (this.db && this.db.open) return true;
    this.stopTranscriptSegmentIndexer();
    return false;
  }

  _drainDirtyTranscriptNotes(batchSize = TRANSCRIPT_INDEX_BATCH) {
    if (!this._transcriptIndexIsUsable()) return 0;

    const { reshredNote } = require("./transcriptSegmentIndex.js");
    let processed = 0;
    for (const noteId of this._dirtyTranscriptNotes) {
      if (processed >= batchSize) break;
      this._dirtyTranscriptNotes.delete(noteId);
      try {
        reshredNote(this.db, noteId);
      } catch (error) {
        debugLogger.error(
          "Transcript segment reshred failed",
          { noteId, error: error.message },
          "transcript-index"
        );
      }
      processed += 1;
    }
    return processed;
  }

  reconcileTranscriptSegments(batchSize = TRANSCRIPT_INDEX_RECONCILE_BATCH) {
    if (!this._transcriptIndexIsUsable()) return 0;

    const candidates = this.db
      .prepare("SELECT id FROM notes WHERE deleted_at IS NULL AND id > ? ORDER BY id ASC LIMIT ?")
      .all(this._transcriptIndexCursor, batchSize);

    if (candidates.length === 0 && this._transcriptIndexCursor !== 0) {
      this._transcriptIndexCursor = 0;
      return 0;
    }

    for (const { id } of candidates) this._markTranscriptDirty(id);
    this._transcriptIndexCursor = candidates.length
      ? candidates[candidates.length - 1].id
      : this._transcriptIndexCursor;

    return this._drainDirtyTranscriptNotes();
  }

  getPendingTranscriptIndexNoteIds(limit = null) {
    if (!this.db) throw new Error("Database not initialized");
    const sql = `SELECT id FROM notes
       WHERE transcript IS NOT NULL AND ${visibleNoteSql()}
         AND id NOT IN (SELECT note_id FROM transcript_segment_index)
       ORDER BY updated_at DESC${limit != null ? " LIMIT ?" : ""}`;
    const rows = limit != null ? this.db.prepare(sql).all(limit) : this.db.prepare(sql).all();
    return rows.map((row) => row.id);
  }

  getSearchIndexStatus() {
    if (!this.db) throw new Error("Database not initialized");
    const indexed = this.db.prepare("SELECT COUNT(*) AS c FROM transcript_segment_index").get().c;
    const totalSegments = this.db.prepare("SELECT COUNT(*) AS c FROM transcript_segments").get().c;
    const pending = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM notes
           WHERE transcript IS NOT NULL AND ${visibleNoteSql()}
             AND id NOT IN (SELECT note_id FROM transcript_segment_index)`
      )
      .get().c;

    return {
      transcript_segments: {
        indexed_notes: indexed,
        pending_notes: pending,
        total_segments: totalSegments,
      },
      transcriptions_fts: this._ftsIndexStatus(FTS_REPAIR.transcriptions),
      notes_fts: this._ftsIndexStatus(FTS_REPAIR.notes),
      transcript_segments_fts: this._ftsIndexStatus(FTS_REPAIR.transcriptSegments),
    };
  }

  _ftsIndexStatus(repair) {
    try {
      const total = this.db.prepare(repair.countTotal).get().c;
      const missing = this.db.prepare(repair.countMissing).get().c;
      return { ready: missing === 0, missing, total };
    } catch (error) {
      debugLogger.error("Could not read a search index's state", {
        table: repair.table,
        error: error.message,
      });
      return { ready: false, missing: null, total: null };
    }
  }

  _runOnce(key, work) {
    try {
      const done = this.db.prepare("SELECT 1 AS x FROM schema_meta WHERE key = ?").get(key);
      if (done) return false;
      work();
      this.db
        .prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, 'done')")
        .run(key);
      debugLogger.info("Ran a one-time database repair", { key });
      return true;
    } catch (error) {
      debugLogger.error("A one-time database repair failed", { key, error: error.message });
      return false;
    }
  }

  _repairFtsIndex(repair) {
    try {
      const missing = this.db.prepare(repair.countMissing).get().c;
      if (missing === 0) return 0;

      const total = this.db.prepare(repair.countTotal).get().c;
      if (missing === total && total > 0) {
        this.db.exec(repair.rebuild);
      } else {
        this.db.prepare(repair.insertMissing).run();
      }
      debugLogger.info("Repaired a search index that was missing documents", {
        table: repair.table,
        missing,
        total,
      });
      return missing;
    } catch (error) {
      // A corrupt index must degrade search, not stop the app booting: this runs inside
      // initDatabase, whose throw propagates to the DatabaseManager constructor.
      debugLogger.error("Could not repair a search index", {
        table: repair.table,
        error: error.message,
      });
      return 0;
    }
  }

  listNoteTranscripts() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          `SELECT id, title, transcript FROM notes WHERE ${visibleNoteSql()} AND transcript IS NOT NULL ORDER BY id ASC`
        )
        .all();
    } catch (error) {
      debugLogger.error("Error listing note transcripts", { error: error.message }, "notes");
      throw error;
    }
  }

  updateNoteTranscriptKeepingUpdatedAt(id, transcript, origin = null) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this._ensureSpeakerNamesRecord(id);
      const info =
        origin != null
          ? this.db
              .prepare(
                `UPDATE notes
                 SET transcript = ?, transcript_origin_ms = ?, transcript_origin_source = ?
               WHERE id = ?`
              )
              .run(transcript, origin.ms, origin.source, id)
          : this.db.prepare("UPDATE notes SET transcript = ? WHERE id = ?").run(transcript, id);
      if (info.changes === 0) return { success: false };
      this._markTranscriptDirty(id);
      this._speakerLabelsChanged(id);
      return { success: true, note: this.db.prepare("SELECT * FROM notes WHERE id = ?").get(id) };
    } catch (error) {
      debugLogger.error(
        "Error updating note transcript",
        { noteId: id, error: error.message },
        "notes"
      );
      throw error;
    }
  }

  updateNote(id, updates) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const allowedFields = [
        "title",
        "content",
        "enhanced_content",
        "enhancement_prompt",
        "enhanced_at_content_hash",
        "enhanced_generated_hash",
        "folder_id",
        "transcript",
        "calendar_event_id",
        "participants",
        "diarization_enabled",
        "expected_speaker_count",
        "deleted_at",
        "client_note_id",
        "mic_audio_path",
        "system_audio_path",
        "meeting_type_id",
        "retranscribe_outcome",
        "transcript_origin_ms",
        "transcript_origin_source",
        "split_parent_note_id",
        "slice_start_s",
        "slice_end_s",
        "call_split_dismissed",
        "audio_duration_seconds",
      ];
      const fields = [];
      const values = [];
      for (const [key, value] of Object.entries(updates)) {
        if (allowedFields.includes(key) && value !== undefined) {
          if (!isAcceptableNoteValue(key, value)) {
            debugLogger.warn(
              "Refused a note field whose value does not match its column",
              { noteId: id, field: key },
              "notes"
            );
            return { success: false };
          }
          fields.push(`${key} = ?`);
          values.push(value);
        }
      }
      if (fields.length === 0) return { success: false };
      const writesTranscript = fields.some((field) => field.startsWith("transcript = "));
      if (writesTranscript) this._ensureSpeakerNamesRecord(id);
      fields.push("updated_at = CURRENT_TIMESTAMP");
      values.push(id);
      const stmt = this.db.prepare(`UPDATE notes SET ${fields.join(", ")} WHERE id = ?`);
      stmt.run(...values);
      if (writesTranscript) this._speakerLabelsChanged(id);
      if (
        fields.some(
          (field) =>
            field.startsWith("transcript = ") ||
            field.startsWith("transcript_origin_ms = ") ||
            field.startsWith("deleted_at = ")
        )
      ) {
        this._markTranscriptDirty(id);
      }
      const fetchStmt = this.db.prepare("SELECT * FROM notes WHERE id = ?");
      const note = fetchStmt.get(id);
      return { success: true, note };
    } catch (error) {
      debugLogger.error("Error updating note", { error: error.message }, "notes");
      throw error;
    }
  }

  getRecordingMarks(noteId) {
    const row = this.db.prepare("SELECT recording_marks FROM notes WHERE id = ?").get(noteId);
    let stored = null;
    try {
      stored = typeof row?.recording_marks === "string" ? JSON.parse(row.recording_marks) : null;
    } catch {
      stored = null;
    }
    const at = Array.isArray(stored?.at) ? stored.at.filter((mark) => Number.isFinite(mark)) : [];
    return { at, zeros: normalizeMarkZeros(stored?.zeros) };
  }

  _writeRecordingMarks(noteId, marks) {
    this.db
      .prepare("UPDATE notes SET recording_marks = ? WHERE id = ?")
      .run(JSON.stringify(marks), noteId);
  }

  addRecordingMark(noteId, atMs) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      if (!this.db.prepare("SELECT 1 FROM notes WHERE id = ?").get(noteId)) {
        return { success: false, reason: "note-not-found" };
      }
      if (!Number.isFinite(atMs) || atMs <= 0) {
        return { success: false, reason: "invalid-time" };
      }
      const { at, zeros } = this.getRecordingMarks(noteId);
      if (at.length >= MAX_CALL_SPLITS) {
        return { success: false, reason: "limit-reached", marks: at };
      }
      if (at.some((mark) => Math.abs(mark - atMs) < MIN_RECORDING_MARK_GAP_MS)) {
        return { success: false, reason: "too-soon", marks: at };
      }
      const next = [...at, atMs].sort((left, right) => left - right);
      this._writeRecordingMarks(noteId, { at: next, zeros });
      return { success: true, marks: next };
    } catch (error) {
      debugLogger.error("Error adding recording mark", { error: error.message }, "notes");
      throw error;
    }
  }

  setRecordingMarkZeros(noteId, zeros) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const { at } = this.getRecordingMarks(noteId);
      if (at.length === 0) return { success: false, reason: "no-marks" };
      this._writeRecordingMarks(noteId, { at, zeros: normalizeMarkZeros(zeros) });
      return { success: true };
    } catch (error) {
      debugLogger.error("Error storing recording mark zeros", { error: error.message }, "notes");
      throw error;
    }
  }

  clearRecordingMarks(noteId) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db.prepare("UPDATE notes SET recording_marks = NULL WHERE id = ?").run(noteId);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error clearing recording marks", { error: error.message }, "notes");
      throw error;
    }
  }

  setNoteCreatedAt(id, utcString) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      if (!isUtcSqliteTimestamp(utcString)) {
        debugLogger.warn(
          "Refused a note created_at that is not a UTC 'YYYY-MM-DD HH:MM:SS' string",
          { noteId: id, value: String(utcString) },
          "notes"
        );
        return { success: false };
      }
      const result = this.db
        .prepare("UPDATE notes SET created_at = ? WHERE id = ?")
        .run(utcString, id);
      if (result.changes === 0) return { success: false };
      return { success: true, note: this.db.prepare("SELECT * FROM notes WHERE id = ?").get(id) };
    } catch (error) {
      debugLogger.error("Error setting note created_at", { error: error.message }, "notes");
      throw error;
    }
  }

  getFolders() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          "SELECT * FROM folders WHERE deleted_at IS NULL ORDER BY sort_order ASC, created_at ASC"
        )
        .all();
    } catch (error) {
      debugLogger.error("Error getting folders", { error: error.message }, "notes");
      throw error;
    }
  }

  createFolder(name) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const trimmed = (name || "").trim();
      if (!trimmed) return { success: false, error: "Folder name is required" };
      const existing = this.db.prepare("SELECT id FROM folders WHERE name = ?").get(trimmed);
      if (existing) return { success: false, error: "A folder with that name already exists" };
      const maxOrder = this.db.prepare("SELECT MAX(sort_order) as max_order FROM folders").get();
      const sortOrder = (maxOrder?.max_order ?? 0) + 1;
      const clientFolderId = randomUUID();
      const result = this.db
        .prepare("INSERT INTO folders (name, sort_order, client_folder_id) VALUES (?, ?, ?)")
        .run(trimmed, sortOrder, clientFolderId);
      const folder = this.db
        .prepare("SELECT * FROM folders WHERE id = ?")
        .get(result.lastInsertRowid);
      return { success: true, folder };
    } catch (error) {
      debugLogger.error("Error creating folder", { error: error.message }, "notes");
      throw error;
    }
  }

  deleteFolder(id) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const folder = this.db.prepare("SELECT * FROM folders WHERE id = ?").get(id);
      if (!folder) return { success: false, error: "Folder not found" };
      if (folder.is_default) return { success: false, error: "Cannot delete default folders" };
      const inFolder = this.db
        .prepare("SELECT id, combined_into_note_id FROM notes WHERE folder_id = ?")
        .all(id);
      const inFolderIds = new Set(inFolder.map((row) => row.id));
      const refiled = inFolder.filter(
        (row) => row.combined_into_note_id != null && !inFolderIds.has(row.combined_into_note_id)
      );
      const refiledIds = new Set(refiled.map((row) => row.id));
      const noteIds = inFolder.map((row) => row.id).filter((noteId) => !refiledIds.has(noteId));
      const restoredNoteIds = this.db
        .prepare(
          `SELECT id FROM notes
            WHERE combined_into_note_id IN (SELECT id FROM notes WHERE folder_id = ?)
              AND folder_id IS NOT ?`
        )
        .all(id, id)
        .map((row) => row.id);
      const refile = this.db.prepare(
        "UPDATE notes SET folder_id = (SELECT c.folder_id FROM notes c WHERE c.id = ?) WHERE id = ?"
      );
      const dropMember = this.db.prepare(
        "DELETE FROM note_combine_members WHERE source_note_id = ?"
      );
      const hardDeleteConversations = this.db.prepare(
        "DELETE FROM agent_conversations WHERE note_id IN (SELECT id FROM notes WHERE folder_id = ?)"
      );
      const hardDeleteNotes = this.db.prepare("DELETE FROM notes WHERE folder_id = ?");
      const hardDeleteFolder = this.db.prepare("DELETE FROM folders WHERE id = ?");
      this.db.transaction(() => {
        for (const row of refiled) refile.run(row.combined_into_note_id, row.id);
        for (const noteId of restoredNoteIds) dropMember.run(noteId);
        hardDeleteConversations.run(id);
        hardDeleteNotes.run(id);
        hardDeleteFolder.run(id);
      })();
      for (const noteId of restoredNoteIds) this._markTranscriptDirty(noteId);
      return { success: true, id, noteIds, restoredNoteIds };
    } catch (error) {
      debugLogger.error("Error deleting folder", { error: error.message }, "notes");
      throw error;
    }
  }

  renameFolder(id, name) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const folder = this.db.prepare("SELECT * FROM folders WHERE id = ?").get(id);
      if (!folder) return { success: false, error: "Folder not found" };
      if (folder.is_default) return { success: false, error: "Cannot rename default folders" };
      const trimmed = (name || "").trim();
      if (!trimmed) return { success: false, error: "Folder name is required" };
      const existing = this.db
        .prepare("SELECT id FROM folders WHERE name = ? AND id != ?")
        .get(trimmed, id);
      if (existing) return { success: false, error: "A folder with that name already exists" };
      this.db
        .prepare("UPDATE folders SET name = ?, updated_at = datetime('now') WHERE id = ?")
        .run(trimmed, id);
      const updated = this.db.prepare("SELECT * FROM folders WHERE id = ?").get(id);
      return { success: true, folder: updated };
    } catch (error) {
      debugLogger.error("Error renaming folder", { error: error.message }, "notes");
      throw error;
    }
  }

  getFolderNoteCounts() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          `SELECT folder_id, COUNT(*) as count FROM notes WHERE ${visibleNoteSql()} GROUP BY folder_id`
        )
        .all();
    } catch (error) {
      debugLogger.error("Error getting folder note counts", { error: error.message }, "notes");
      throw error;
    }
  }

  getActions() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db.prepare("SELECT * FROM actions ORDER BY sort_order ASC, created_at ASC").all();
    } catch (error) {
      debugLogger.error("Error getting actions", { error: error.message }, "notes");
      throw error;
    }
  }

  getAction(id) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db.prepare("SELECT * FROM actions WHERE id = ?").get(id) || null;
    } catch (error) {
      debugLogger.error("Error getting action", { error: error.message }, "notes");
      throw error;
    }
  }

  createAction(name, description, prompt, icon = "sparkles") {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const trimmedName = (name || "").trim();
      const trimmedPrompt = (prompt || "").trim();
      if (!trimmedName) return { success: false, error: "Action name is required" };
      if (!trimmedPrompt) return { success: false, error: "Action prompt is required" };
      const maxOrder = this.db.prepare("SELECT MAX(sort_order) as max_order FROM actions").get();
      const sortOrder = (maxOrder?.max_order ?? 0) + 1;
      const result = this.db
        .prepare(
          "INSERT INTO actions (name, description, prompt, icon, sort_order) VALUES (?, ?, ?, ?, ?)"
        )
        .run(trimmedName, (description || "").trim(), trimmedPrompt, icon || "sparkles", sortOrder);
      const action = this.db
        .prepare("SELECT * FROM actions WHERE id = ?")
        .get(result.lastInsertRowid);
      return { success: true, action };
    } catch (error) {
      debugLogger.error("Error creating action", { error: error.message }, "notes");
      throw error;
    }
  }

  updateAction(id, updates) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const allowedFields = ["name", "description", "prompt", "icon", "sort_order"];
      const fields = [];
      const values = [];
      for (const [key, value] of Object.entries(updates)) {
        if (allowedFields.includes(key) && value !== undefined) {
          fields.push(`${key} = ?`);
          values.push(value);
        }
      }
      if (fields.length === 0) return { success: false };
      fields.push("updated_at = CURRENT_TIMESTAMP");
      values.push(id);
      this.db.prepare(`UPDATE actions SET ${fields.join(", ")} WHERE id = ?`).run(...values);
      const action = this.db.prepare("SELECT * FROM actions WHERE id = ?").get(id);
      return { success: true, action };
    } catch (error) {
      debugLogger.error("Error updating action", { error: error.message }, "notes");
      throw error;
    }
  }

  deleteAction(id) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const action = this.db.prepare("SELECT * FROM actions WHERE id = ?").get(id);
      if (!action) return { success: false, error: "Action not found" };
      if (action.is_builtin) return { success: false, error: "Cannot delete built-in actions" };
      this.db.prepare("DELETE FROM actions WHERE id = ?").run(id);
      return { success: true, id };
    } catch (error) {
      debugLogger.error("Error deleting action", { error: error.message }, "notes");
      throw error;
    }
  }

  deleteNote(id) {
    try {
      if (!this.db) {
        throw new Error("Database not initialized");
      }
      // speaker_mappings and note_speaker_embeddings cascade from notes(id), and the
      // notes_fts triggers drop the index entry. agent_conversations.note_id was added
      // by a plain ALTER TABLE and has no foreign key, so it must be cleared by hand.
      const deleteConversations = this.db.prepare(
        "DELETE FROM agent_conversations WHERE note_id = ?"
      );
      const deleteNote = this.db.prepare("DELETE FROM notes WHERE id = ?");
      const changes = this.db.transaction(() => {
        deleteConversations.run(id);
        return deleteNote.run(id).changes;
      })();
      return { success: changes > 0, id };
    } catch (error) {
      debugLogger.error("Error deleting note", { error: error.message }, "notes");
      throw error;
    }
  }

  _installHiddenFreeze() {
    const changed = this.db
      .prepare("PRAGMA table_info(notes)")
      .all()
      .map((column) => column.name)
      .filter((name) => !HIDDEN_FREEZE_ALWAYS_EXEMPT.has(name))
      .map((name) =>
        HIDDEN_FREEZE_NULL_ONLY.has(name)
          ? `(new."${name}" IS NOT old."${name}" AND new."${name}" IS NOT NULL)`
          : `new."${name}" IS NOT old."${name}"`
      );
    this.db.exec("DROP TRIGGER IF EXISTS notes_hidden_frozen");
    this.db.exec(`
      CREATE TRIGGER notes_hidden_frozen BEFORE UPDATE ON notes
      WHEN old.combined_into_note_id IS NOT NULL AND new.combined_into_note_id IS NOT NULL
        AND (${changed.join(" OR ")})
      BEGIN
        SELECT RAISE(ABORT, 'note-hidden');
      END
    `);
  }

  hideNotesInto(combinedNoteId, orderedSourceIds) {
    const hide = this.db.prepare("UPDATE notes SET combined_into_note_id = ? WHERE id = ?");
    const member = this.db.prepare(
      "INSERT OR REPLACE INTO note_combine_members (source_note_id, combined_note_id, ordinal) VALUES (?, ?, ?)"
    );
    this.db.transaction(() => {
      orderedSourceIds.forEach((sourceId, index) => {
        hide.run(combinedNoteId, sourceId);
        member.run(sourceId, combinedNoteId, index + 1);
      });
    })();
  }

  hiddenSourceIdsOf(noteId) {
    return this.db
      .prepare(
        `SELECT n.id FROM notes n
           LEFT JOIN note_combine_members m ON m.source_note_id = n.id
          WHERE n.combined_into_note_id = ?
          ORDER BY COALESCE(m.ordinal, 0), n.id`
      )
      .all(noteId)
      .map((row) => row.id);
  }

  noteIdsWithHiddenSources(noteIds) {
    if (!noteIds.length) return new Set();
    const placeholders = noteIds.map(() => "?").join(", ");
    return new Set(
      this.db
        .prepare(
          `SELECT DISTINCT combined_into_note_id AS id FROM notes
            WHERE combined_into_note_id IN (${placeholders})`
        )
        .all(...noteIds)
        .map((row) => row.id)
    );
  }

  splitFamilyIdsOf(noteId) {
    const parentOf = this.db.prepare(
      "SELECT split_parent_note_id AS parent FROM notes WHERE id = ?"
    );
    const childrenOf = this.db.prepare(
      "SELECT id FROM notes WHERE split_parent_note_id = ? AND id != ?"
    );
    const seen = new Set();
    const queue = [noteId];
    while (queue.length) {
      const id = queue.shift();
      if (id == null || seen.has(id)) continue;
      const row = parentOf.get(id);
      if (!row) continue;
      seen.add(id);
      if (Number.isInteger(row.parent) && row.parent !== id) queue.push(row.parent);
      for (const child of childrenOf.all(id, id)) queue.push(child.id);
    }
    return [...seen];
  }

  combineLineageHasSource(noteId, sourceNoteId) {
    const member = this.db
      .prepare("SELECT combined_note_id FROM note_combine_members WHERE source_note_id = ?")
      .get(sourceNoteId);
    if (!member) return false;
    if (member.combined_note_id === noteId) return true;
    return this.splitFamilyIdsOf(member.combined_note_id).includes(noteId);
  }

  combinedSourcesOf(sourceNoteIds) {
    if (!sourceNoteIds.length) return [];
    const placeholders = sourceNoteIds.map(() => "?").join(", ");
    return this.db
      .prepare(
        `SELECT n.id, n.title, n.created_at, n.audio_duration_seconds, m.ordinal
           FROM notes n
           LEFT JOIN note_combine_members m ON m.source_note_id = n.id
          WHERE n.id IN (${placeholders})`
      )
      .all(...sourceNoteIds);
  }

  combineDeleteOptionsOf(noteId) {
    const sourceIds = this.hiddenSourceIdsOf(noteId);
    if (sourceIds.length === 0) return { hiddenSourceCount: 0, options: [], defaultOption: null };
    const survivors = this.splitFamilyIdsOf(noteId)
      .filter((id) => id !== noteId)
      .map((id) => this.getNote(id))
      .filter((note) => isVisibleNote(note))
      .sort((a, b) =>
        a.created_at === b.created_at ? a.id - b.id : a.created_at < b.created_at ? -1 : 1
      );
    if (survivors.length > 0) {
      return {
        hiddenSourceCount: sourceIds.length,
        options: ["keep", "delete"],
        defaultOption: "keep",
        survivorId: survivors[0].id,
      };
    }
    return {
      hiddenSourceCount: sourceIds.length,
      options: ["restore", "delete"],
      defaultOption: "restore",
      survivorId: null,
    };
  }

  repointHiddenSources(fromNoteId, toNoteId) {
    this.db.transaction(() => {
      this.db
        .prepare("UPDATE notes SET combined_into_note_id = ? WHERE combined_into_note_id = ?")
        .run(toNoteId, fromNoteId);
      this.db
        .prepare("UPDATE note_combine_members SET combined_note_id = ? WHERE combined_note_id = ?")
        .run(toNoteId, fromNoteId);
    })();
  }

  _deleteRestoringSources(noteId, sourceIds) {
    const dropMember = this.db.prepare("DELETE FROM note_combine_members WHERE source_note_id = ?");
    const changes = this.db.transaction(() => {
      this.db.prepare("DELETE FROM agent_conversations WHERE note_id = ?").run(noteId);
      for (const sourceId of sourceIds) dropMember.run(sourceId);
      return this.db.prepare("DELETE FROM notes WHERE id = ?").run(noteId).changes;
    })();
    for (const sourceId of sourceIds) this._reindexTranscriptNow(sourceId);
    return { success: changes > 0, id: noteId, restoredNoteIds: sourceIds, deletedSourceIds: [] };
  }

  separateCombinedNote(combinedNoteId) {
    const note = this.getNote(combinedNoteId);
    if (!note) return { success: false, reason: "not-found" };
    if (!isVisibleNote(note)) {
      return { success: false, reason: "combined", combinedInto: note.combined_into_note_id };
    }
    const sourceIds = this.hiddenSourceIdsOf(combinedNoteId);
    if (note.transcript_origin_source !== "combined" || sourceIds.length === 0) {
      return { success: false, reason: "not-combined" };
    }
    if (note.split_parent_note_id != null) return { success: false, reason: "split" };
    return this._deleteRestoringSources(combinedNoteId, sourceIds);
  }

  deleteNoteWithOriginals(noteId, originals) {
    const note = this.getNote(noteId);
    if (!note) return { success: false, id: noteId };
    if (note.combined_into_note_id != null) {
      return {
        success: false,
        id: noteId,
        reason: "combined",
        combinedInto: note.combined_into_note_id,
      };
    }
    const plan = this.combineDeleteOptionsOf(noteId);
    if (plan.hiddenSourceCount === 0) {
      return { ...this.deleteNote(noteId), restoredNoteIds: [], deletedSourceIds: [] };
    }
    const choice = plan.options.includes(originals) ? originals : plan.defaultOption;
    const sourceIds = this.hiddenSourceIdsOf(noteId);
    if (choice === "restore") return this._deleteRestoringSources(noteId, sourceIds);

    const deleteConversations = this.db.prepare(
      "DELETE FROM agent_conversations WHERE note_id = ?"
    );
    const deleteNote = this.db.prepare("DELETE FROM notes WHERE id = ?");
    if (choice === "keep") {
      const changes = this.db.transaction(() => {
        this.repointHiddenSources(noteId, plan.survivorId);
        deleteConversations.run(noteId);
        return deleteNote.run(noteId).changes;
      })();
      return {
        success: changes > 0,
        id: noteId,
        restoredNoteIds: [],
        deletedSourceIds: [],
        keptHiddenIn: plan.survivorId,
      };
    }
    const changes = this.db.transaction(() => {
      for (const sourceId of sourceIds) {
        deleteConversations.run(sourceId);
        deleteNote.run(sourceId);
      }
      deleteConversations.run(noteId);
      return deleteNote.run(noteId).changes;
    })();
    return { success: changes > 0, id: noteId, restoredNoteIds: [], deletedSourceIds: sourceIds };
  }

  reconcileCombineMembers() {
    try {
      const rows = this.db
        .prepare(
          `SELECT m.source_note_id AS sourceId, m.combined_note_id AS combinedId,
                  n.combined_into_note_id AS pointer
             FROM note_combine_members m
             JOIN notes n ON n.id = m.source_note_id`
        )
        .all();
      const restoredNoteIds = [];
      const drop = this.db.prepare("DELETE FROM note_combine_members WHERE source_note_id = ?");
      const repoint = this.db.prepare(
        "UPDATE note_combine_members SET combined_note_id = ? WHERE source_note_id = ?"
      );
      this.db.transaction(() => {
        for (const row of rows) {
          if (row.pointer == null) {
            drop.run(row.sourceId);
            restoredNoteIds.push(row.sourceId);
          } else if (row.pointer !== row.combinedId) {
            repoint.run(row.pointer, row.sourceId);
          }
        }
      })();
      for (const sourceId of restoredNoteIds) this._markTranscriptDirty(sourceId);
      return { restoredNoteIds };
    } catch (error) {
      debugLogger.error("Could not reconcile combined notes", { error: error.message }, "notes");
      return { restoredNoteIds: [] };
    }
  }

  countCombinedRestoresInFolder(folderId) {
    return this.db
      .prepare(
        `SELECT COUNT(DISTINCT c.id) AS n FROM notes c
           JOIN notes s ON s.combined_into_note_id = c.id
          WHERE c.folder_id = ? AND s.folder_id IS NOT ?`
      )
      .get(folderId, folderId).n;
  }

  hiddenNoteIds() {
    return this.db
      .prepare("SELECT id FROM notes WHERE combined_into_note_id IS NOT NULL")
      .all()
      .map((row) => row.id);
  }

  createAgentConversation(title = "Untitled", noteId = null) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const clientConversationId = randomUUID();
      const result = this.db
        .prepare(
          "INSERT INTO agent_conversations (title, note_id, client_conversation_id) VALUES (?, ?, ?)"
        )
        .run(title, noteId, clientConversationId);
      return this.db
        .prepare("SELECT * FROM agent_conversations WHERE id = ?")
        .get(result.lastInsertRowid);
    } catch (error) {
      debugLogger.error("Error creating agent conversation", { error: error.message }, "database");
      throw error;
    }
  }

  getConversationsForNote(noteId, limit = 20) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          `SELECT c.id, c.title, c.created_at, c.updated_at,
            COUNT(m.id) AS message_count
          FROM agent_conversations c
          LEFT JOIN agent_messages m ON m.conversation_id = c.id
          WHERE c.note_id = ?
          GROUP BY c.id
          ORDER BY c.updated_at DESC
          LIMIT ?`
        )
        .all(noteId, limit);
    } catch (error) {
      debugLogger.error(
        "Error getting conversations for note",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  getAgentConversations(limit = 50) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          "SELECT * FROM agent_conversations WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT ?"
        )
        .all(limit);
    } catch (error) {
      debugLogger.error("Error getting agent conversations", { error: error.message }, "database");
      throw error;
    }
  }

  getAgentConversation(id) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const conversation = this.db
        .prepare("SELECT * FROM agent_conversations WHERE id = ?")
        .get(id);
      if (!conversation) return null;
      const messages = this.db
        .prepare("SELECT * FROM agent_messages WHERE conversation_id = ? ORDER BY created_at ASC")
        .all(id);
      return { ...conversation, messages };
    } catch (error) {
      debugLogger.error("Error getting agent conversation", { error: error.message }, "database");
      throw error;
    }
  }

  deleteAgentConversation(id) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      // agent_messages cascades from agent_conversations(id).
      const result = this.db.prepare("DELETE FROM agent_conversations WHERE id = ?").run(id);
      return { success: result.changes > 0 };
    } catch (error) {
      debugLogger.error("Error deleting agent conversation", { error: error.message }, "database");
      throw error;
    }
  }

  updateAgentConversationTitle(id, title) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db
        .prepare(
          "UPDATE agent_conversations SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
        )
        .run(title, id);
      return { success: true };
    } catch (error) {
      debugLogger.error(
        "Error updating agent conversation title",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  saveGoogleTokens(tokens) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const stmt = this.db.prepare(
        `INSERT INTO google_calendar_tokens (google_email, access_token, refresh_token, expires_at, scope)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(google_email) DO UPDATE SET
           access_token = excluded.access_token,
           refresh_token = excluded.refresh_token,
           expires_at = excluded.expires_at,
           scope = excluded.scope,
           updated_at = CURRENT_TIMESTAMP`
      );
      stmt.run(
        tokens.google_email,
        tokens.access_token,
        tokens.refresh_token,
        tokens.expires_at,
        tokens.scope
      );
      return { success: true };
    } catch (error) {
      debugLogger.error("Error saving Google tokens", { error: error.message }, "gcal");
      throw error;
    }
  }

  getGoogleTokens() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db.prepare("SELECT * FROM google_calendar_tokens LIMIT 1").get() || null;
    } catch (error) {
      debugLogger.error("Error getting Google tokens", { error: error.message }, "gcal");
      throw error;
    }
  }

  getGoogleTokensByEmail(email) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return (
        this.db.prepare("SELECT * FROM google_calendar_tokens WHERE google_email = ?").get(email) ||
        null
      );
    } catch (error) {
      debugLogger.error("Error getting Google tokens by email", { error: error.message }, "gcal");
      throw error;
    }
  }

  addAgentMessage(conversationId, role, content, metadata) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const metadataStr = metadata ? JSON.stringify(metadata) : null;
      const result = this.db
        .prepare(
          "INSERT INTO agent_messages (conversation_id, role, content, metadata) VALUES (?, ?, ?, ?)"
        )
        .run(conversationId, role, content, metadataStr);
      this.db
        .prepare("UPDATE agent_conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .run(conversationId);
      return this.db
        .prepare("SELECT * FROM agent_messages WHERE id = ?")
        .get(result.lastInsertRowid);
    } catch (error) {
      debugLogger.error("Error adding agent message", { error: error.message }, "database");
      throw error;
    }
  }

  getAllGoogleTokens() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db.prepare("SELECT * FROM google_calendar_tokens").all();
    } catch (error) {
      debugLogger.error("Error getting all Google tokens", { error: error.message }, "gcal");
      throw error;
    }
  }

  getGoogleAccounts() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare("SELECT google_email AS email FROM google_calendar_tokens ORDER BY created_at ASC")
        .all();
    } catch (error) {
      debugLogger.error("Error getting Google accounts", { error: error.message }, "gcal");
      throw error;
    }
  }

  removeGoogleAccount(email) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const transaction = this.db.transaction(() => {
        const calendarIds = this.db
          .prepare("SELECT id FROM google_calendars WHERE account_email = ?")
          .all(email)
          .map((c) => c.id);
        if (calendarIds.length > 0) {
          const placeholders = calendarIds.map(() => "?").join(", ");
          this.db
            .prepare(`DELETE FROM calendar_events WHERE calendar_id IN (${placeholders})`)
            .run(...calendarIds);
        }
        this.db.prepare("DELETE FROM google_calendars WHERE account_email = ?").run(email);
        this.db.prepare("DELETE FROM google_calendar_tokens WHERE google_email = ?").run(email);
      });
      transaction();
      return { success: true };
    } catch (error) {
      debugLogger.error("Error removing Google account", { error: error.message }, "gcal");
      throw error;
    }
  }

  deleteGoogleTokens() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db.prepare("DELETE FROM google_calendar_tokens").run();
      return { success: true };
    } catch (error) {
      debugLogger.error("Error deleting Google tokens", { error: error.message }, "gcal");
      throw error;
    }
  }

  saveGoogleCalendars(calendars, accountEmail = null) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const stmt = this.db.prepare(
        `INSERT INTO google_calendars (id, summary, description, background_color, account_email, is_primary)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           summary = excluded.summary,
           description = excluded.description,
           background_color = excluded.background_color,
           account_email = excluded.account_email,
           is_primary = excluded.is_primary`
      );
      for (const cal of calendars) {
        stmt.run(
          cal.id,
          cal.summary,
          cal.description || null,
          cal.background_color || null,
          accountEmail,
          cal.is_primary ? 1 : 0
        );
      }
      return { success: true };
    } catch (error) {
      debugLogger.error("Error saving Google calendars", { error: error.message }, "gcal");
      throw error;
    }
  }

  applyPrimaryOnlyToSelection(primaryOnly) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db
        .prepare(
          "UPDATE google_calendars SET is_selected = CASE WHEN ? = 1 THEN is_primary ELSE 1 END"
        )
        .run(primaryOnly ? 1 : 0);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error applying primary-only selection", { error: error.message }, "gcal");
      throw error;
    }
  }

  getGoogleCalendars(accountEmail = null) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      if (accountEmail) {
        return this.db
          .prepare("SELECT * FROM google_calendars WHERE account_email = ?")
          .all(accountEmail);
      }
      return this.db.prepare("SELECT * FROM google_calendars").all();
    } catch (error) {
      debugLogger.error("Error getting Google calendars", { error: error.message }, "gcal");
      throw error;
    }
  }

  updateCalendarSelection(calendarId, isSelected) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db
        .prepare("UPDATE google_calendars SET is_selected = ? WHERE id = ?")
        .run(isSelected ? 1 : 0, calendarId);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error updating calendar selection", { error: error.message }, "gcal");
      throw error;
    }
  }

  getAgentMessages(conversationId) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare("SELECT * FROM agent_messages WHERE conversation_id = ? ORDER BY created_at ASC")
        .all(conversationId);
    } catch (error) {
      debugLogger.error("Error getting agent messages", { error: error.message }, "database");
      throw error;
    }
  }

  getSelectedCalendars(accountEmail = null) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      if (accountEmail) {
        return this.db
          .prepare("SELECT * FROM google_calendars WHERE is_selected = 1 AND account_email = ?")
          .all(accountEmail);
      }
      return this.db.prepare("SELECT * FROM google_calendars WHERE is_selected = 1").all();
    } catch (error) {
      debugLogger.error("Error getting selected calendars", { error: error.message }, "gcal");
      throw error;
    }
  }

  upsertCalendarEvents(events) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const transaction = this.db.transaction((eventList) => {
        const stmt = this.db.prepare(
          "INSERT OR REPLACE INTO calendar_events (id, calendar_id, summary, start_time, end_time, is_all_day, status, hangout_link, conference_data, organizer_email, attendees_count, attendees, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)"
        );
        for (const e of eventList) {
          stmt.run(
            e.id,
            e.calendar_id,
            e.summary || null,
            e.start_time,
            e.end_time,
            e.is_all_day ? 1 : 0,
            e.status || "confirmed",
            e.hangout_link || null,
            e.conference_data || null,
            e.organizer_email || null,
            e.attendees_count || 0,
            e.attendees || null
          );
        }
      });
      transaction(events);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error upserting calendar events", { error: error.message }, "gcal");
      throw error;
    }
  }

  getActiveEvents() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          "SELECT * FROM calendar_events WHERE datetime(start_time) <= datetime('now') AND datetime(end_time) > datetime('now') AND is_all_day = 0 AND status = 'confirmed' ORDER BY start_time ASC"
        )
        .all();
    } catch (error) {
      debugLogger.error("Error getting active events", { error: error.message }, "gcal");
      throw error;
    }
  }

  searchNotes(query, limit = 50) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const ftsQuery = buildNoteSearchQuery(query);
      if (!ftsQuery) return [];
      return this.db
        .prepare(
          `
        SELECT n.*
        FROM notes n
        JOIN notes_fts ON notes_fts.rowid = n.id
        WHERE notes_fts MATCH ? AND ${visibleNoteSql("n")}
        ORDER BY notes_fts.rank
        LIMIT ?
      `
        )
        .all(ftsQuery, limit);
    } catch (error) {
      debugLogger.error("Error searching notes", { error: error.message }, "database");
      throw error;
    }
  }

  toTranscriptionSummary(transcription) {
    const text = transcription.text || "";
    return {
      id: transcription.id,
      timestamp: transcription.timestamp,
      created_at: transcription.created_at,
      chars: text.length,
      snippet: text.slice(0, NOTE_SNIPPET_CHARS),
    };
  }

  toNoteSearchSummary(note) {
    const enhanced = (note.enhanced_content || "").trim();
    const plain = (note.content || "").trim();
    const bodyKind = enhanced
      ? "enhanced"
      : plain
        ? "plain"
        : note.transcript
          ? "transcript"
          : "empty";
    const source = enhanced || plain || "";

    return {
      id: note.id,
      title: note.title,
      note_type: note.note_type,
      folder_id: note.folder_id,
      created_at: note.created_at,
      updated_at: note.updated_at,
      calendar_event_id: note.calendar_event_id,
      meeting_type_id: note.meeting_type_id,
      body_kind: bodyKind,
      has_enhanced: enhanced.length > 0,
      has_transcript: note.transcript != null,
      snippet: source.slice(0, NOTE_SNIPPET_CHARS),
    };
  }

  getNoteSummaries(options = {}) {
    if (!this.db) throw new Error("Database not initialized");

    const { noteType = null, folderId = null, since = null, until = null, limit = 20 } = options;

    const { from, to } = resolveDateRange(since, until);
    const cappedLimit = Math.max(1, Math.min(Number(limit) || 20, MAX_NOTE_SUMMARY_LIMIT));

    const where = [];
    const params = [];
    if (noteType) {
      where.push("n.note_type = ?");
      params.push(noteType);
    }
    if (folderId != null) {
      where.push("n.folder_id = ?");
      params.push(folderId);
    }
    if (from) {
      where.push("datetime(n.created_at) >= datetime(?)");
      params.push(from.sql);
    }
    if (to) {
      where.push("datetime(n.created_at) < datetime(?)");
      params.push(to.sql);
    }

    const rows = this.db
      .prepare(
        `SELECT n.id, n.title, n.note_type, n.folder_id, n.created_at, n.updated_at,
                n.calendar_event_id, n.meeting_type_id,
                f.name AS folder,
                n.transcript IS NOT NULL AS has_transcript,
                length(COALESCE(n.enhanced_content, '')) AS enhanced_chars,
                length(COALESCE(n.content, '')) AS content_chars,
                substr(COALESCE(n.enhanced_content, ''), 1, ?) AS enhanced_preview,
                substr(COALESCE(n.content, ''), 1, ?) AS content_preview,
                EXISTS(
                  SELECT 1 FROM transcript_segments ts
                  WHERE ts.note_id = n.id AND ts.speaker_name IS NULL AND ts.speaker_id IS NOT NULL
                ) AS has_unmapped_speakers
         FROM notes n
         LEFT JOIN folders f ON f.id = n.folder_id
         WHERE ${[visibleNoteSql("n"), ...where].join(" AND ")}
         ORDER BY n.created_at DESC
         LIMIT ?`
      )
      .all(NOTE_PREVIEW_CHARS, NOTE_PREVIEW_CHARS, ...params, cappedLimit);

    const { renderSegments } = require("./noteBody");
    const { segmentRowsForNote, readSpeakerMappings } = require("./transcriptSegmentIndex");

    const notes = rows.map((row) => {
      const enhanced = (row.enhanced_preview || "").trim();
      const plain = (row.content_preview || "").trim();

      let bodyKind = "empty";
      let preview = "";
      let bodyChars = 0;

      if (enhanced) {
        bodyKind = "enhanced";
        preview = enhanced;
        bodyChars = row.enhanced_chars;
      } else if (plain) {
        bodyKind = "plain";
        preview = plain;
        bodyChars = row.content_chars;
      } else if (row.has_transcript) {
        const segments = segmentRowsForNote(this.db, row.id, NOTE_PREVIEW_SEGMENTS);
        const rendered = renderSegments(segments, readSpeakerMappings(this.db, row.id));
        if (rendered.segmentCount > 0 && rendered.text) {
          bodyKind = "transcript";
          preview = rendered.text.slice(0, NOTE_PREVIEW_CHARS);
          bodyChars = rendered.text.length;
        }
      }

      return {
        id: row.id,
        title: row.title,
        note_type: row.note_type,
        folder: row.folder,
        folder_id: row.folder_id,
        created_at: row.created_at,
        updated_at: row.updated_at,
        calendar_event_id: row.calendar_event_id,
        meeting_type_id: row.meeting_type_id,
        body_kind: bodyKind,
        body_chars: bodyChars,
        has_enhanced: row.enhanced_chars > 0,
        has_transcript: Boolean(row.has_transcript),
        has_unmapped_speakers: Boolean(row.has_unmapped_speakers),
        preview,
      };
    });

    return {
      notes,
      resolved_range: { since: from ? from.sql : null, until: to ? to.sql : null },
    };
  }

  getNoteDetail(id, options = {}) {
    if (!this.db) throw new Error("Database not initialized");

    const {
      include = ["body"],
      maxChars = 20000,
      transcriptOffset = 0,
      transcriptLimit = 200,
    } = options;

    const note = this.db.prepare("SELECT * FROM notes WHERE id = ?").get(id);
    if (!note || note.deleted_at) {
      const error = new Error(`Note ${id} not found`);
      error.code = "NOT_FOUND";
      throw error;
    }
    if (!isVisibleNote(note)) return { id: note.id, combinedInto: note.combined_into_note_id };

    const cappedChars = Math.max(1, Math.min(Number(maxChars) || 20000, MAX_NOTE_FIELD_CHARS));
    const { resolveNoteBody } = require("./noteBody");
    const wanted = new Set(include);

    const detail = {
      id: note.id,
      title: note.title,
      note_type: note.note_type,
      folder_id: note.folder_id,
      created_at: note.created_at,
      updated_at: note.updated_at,
      calendar_event_id: note.calendar_event_id,
      meeting_type_id: note.meeting_type_id,
      has_enhanced: Boolean((note.enhanced_content || "").trim()),
      has_transcript: note.transcript != null,
    };

    const resolved = resolveNoteBody(this.db, note, { maxChars: cappedChars });
    detail.body_kind = resolved.body_kind;
    detail.body_chars = resolved.body_chars;
    detail.has_unmapped_speakers = resolved.has_unmapped_speakers;

    if (wanted.has("body")) {
      detail.body = resolved.body;
      detail.body_truncated = resolved.truncated;
    }

    for (const [key, column] of [
      ["enhanced_content", "enhanced_content"],
      ["content", "content"],
    ]) {
      if (!wanted.has(key)) continue;
      const value = note[column] ?? "";
      detail[key] = value.slice(0, cappedChars);
      detail[`${key}_truncated`] = value.length > cappedChars;
      detail[`${key}_chars`] = value.length;
    }

    if (wanted.has("transcript")) {
      const { segmentRowsForNote } = require("./transcriptSegmentIndex");
      const offset = Math.max(0, Number(transcriptOffset) || 0);
      const limit = Math.max(1, Math.min(Number(transcriptLimit) || 200, MAX_TRANSCRIPT_PAGE));

      const indexed =
        this.db
          .prepare("SELECT COUNT(*) AS c FROM transcript_segment_index WHERE note_id = ?")
          .get(id).c > 0;

      const all = segmentRowsForNote(this.db, id);
      const segments = all.slice(offset, offset + limit).map(({ note_id: _noteId, ...row }) => row);

      detail.transcript = {
        segments,
        total_segments: all.length,
        indexed,
        next_offset: offset + segments.length < all.length ? offset + segments.length : null,
      };
    }

    return detail;
  }

  resolvePerson(name, limit = 5) {
    if (!this.db) throw new Error("Database not initialized");
    return peopleResolver.resolve(this.db, name, limit);
  }

  getPersonActivity(options = {}) {
    if (!this.db) throw new Error("Database not initialized");
    return peopleResolver.activity(this.db, options);
  }

  listPeople(options = {}) {
    if (!this.db) throw new Error("Database not initialized");
    return peopleResolver.list(this.db, options);
  }

  getFolderSummaries() {
    if (!this.db) throw new Error("Database not initialized");
    return this.db
      .prepare(
        `SELECT f.id, f.name, f.is_default,
                (SELECT COUNT(*) FROM notes n WHERE n.folder_id = f.id AND ${visibleNoteSql("n")}) AS note_count
         FROM folders f
         ORDER BY f.sort_order ASC, f.name ASC`
      )
      .all();
  }

  getMeetingTypeSummaries() {
    if (!this.db) throw new Error("Database not initialized");
    return this.db
      .prepare("SELECT id, name, is_builtin FROM meeting_types ORDER BY is_builtin DESC, name ASC")
      .all();
  }

  getCalendarEventsForMcp(options = {}) {
    if (!this.db) throw new Error("Database not initialized");
    const { since = null, until = null, noteId = null, eventId = null, limit = 20 } = options;
    const { from, to } = resolveDateRange(since, until);
    const cappedLimit = Math.max(1, Math.min(Number(limit) || 20, MAX_NOTE_SUMMARY_LIMIT));

    const where = [];
    const params = [];
    if (eventId) {
      where.push("e.id = ?");
      params.push(eventId);
    }
    if (noteId != null) {
      where.push(
        `EXISTS (SELECT 1 FROM notes n WHERE n.calendar_event_id = e.id AND ${visibleNoteSql("n")} AND n.id = ?)`
      );
      params.push(noteId);
    }
    if (from) {
      where.push(
        `((e.is_all_day = 1 AND date(e.start_time) >= date(?))
          OR (e.is_all_day = 0 AND datetime(e.start_time) >= datetime(?)))`
      );
      params.push(from.localDate, from.sql);
    }
    if (to) {
      where.push(
        `((e.is_all_day = 1 AND date(e.start_time) < date(?))
          OR (e.is_all_day = 0 AND datetime(e.start_time) < datetime(?)))`
      );
      params.push(to.localDate, to.sql);
    }

    const rows = this.db
      .prepare(
        `SELECT e.id, e.summary, e.start_time, e.end_time, e.is_all_day, e.status,
                e.organizer_email, e.hangout_link, e.attendees,
                (SELECT n.id FROM notes n
                  WHERE n.calendar_event_id = e.id AND ${visibleNoteSql("n")}
                  ORDER BY n.id LIMIT 1) AS linked_note_id
         FROM calendar_events e
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY e.start_time DESC
         LIMIT ?`
      )
      .all(...params, cappedLimit);

    return rows.map((row) => {
      let attendees = [];
      try {
        attendees = JSON.parse(row.attendees || "[]");
      } catch {
        attendees = [];
      }
      if (!Array.isArray(attendees)) attendees = [];
      return {
        ...row,
        is_all_day: Boolean(row.is_all_day),
        attendees_count: attendees.length,
        attendees: attendees.map((attendee) => ({
          email: attendee?.email ?? null,
          display_name: attendee?.displayName ?? null,
          response_status: attendee?.responseStatus ?? null,
        })),
      };
    });
  }

  getStats(options = {}) {
    if (!this.db) throw new Error("Database not initialized");
    const { groupBy = "week", since = null, until = null, bySpeaker = false } = options;
    const { from, to } = resolveDateRange(since, until);

    const buckets_by_group = { day: "%Y-%m-%d", week: "%Y-W%W", month: "%Y-%m" };
    const bucket = Object.prototype.hasOwnProperty.call(buckets_by_group, groupBy)
      ? buckets_by_group[groupBy]
      : null;
    if (!bucket) {
      const error = new Error(`Invalid group_by: ${groupBy}`);
      error.code = "VALIDATION";
      throw error;
    }

    const where = [];
    const params = [];
    if (from) {
      where.push("datetime(n.created_at) >= datetime(?)");
      params.push(from.sql);
    }
    if (to) {
      where.push("datetime(n.created_at) < datetime(?)");
      params.push(to.sql);
    }

    const buckets = this.db
      .prepare(
        // MATERIALIZED despite the single reference: inlining re-evaluates the correlated
        // per-note subquery once per *column* that reads it, and the aggregate reads
        // duration_seconds twice. Measured on 20k notes / 2M segments: 992ms inlined
        // against 500ms materialised, both with the covering index.
        `WITH note_duration AS MATERIALIZED (
           SELECT strftime('${bucket}', n.created_at) AS bucket,
                  n.note_type AS note_type,
                  COALESCE(
                    n.audio_duration_seconds,
                    (SELECT ROUND(SUM(MIN(d.gap_ms, ${SEGMENT_GAP_CAP_MS})) / 1000.0)
                       FROM (SELECT s.offset_ms - LAG(s.offset_ms) OVER (ORDER BY s.seq) AS gap_ms
                               FROM transcript_segments s
                              WHERE s.note_id = n.id AND s.offset_ms IS NOT NULL) d
                      WHERE d.gap_ms IS NOT NULL AND d.gap_ms >= 0)
                  ) AS duration_seconds
             FROM notes n
            WHERE ${[visibleNoteSql("n"), ...where].join(" AND ")}
         )
         SELECT bucket,
                COUNT(*) AS notes,
                SUM(CASE WHEN note_type = 'meeting' THEN 1 ELSE 0 END) AS meetings,
                SUM(duration_seconds) AS total_duration_seconds,
                SUM(CASE WHEN duration_seconds IS NULL THEN 0 ELSE 1 END) AS notes_with_duration
           FROM note_duration
          GROUP BY bucket
          ORDER BY bucket ASC`
      )
      .all(...params);

    const result = { group_by: groupBy, buckets };

    if (bySpeaker) {
      const speakerWhere = ["s.speaker_name IS NOT NULL"];
      const speakerParams = [];
      if (from) {
        speakerWhere.push("datetime(n.created_at) >= datetime(?)");
        speakerParams.push(from.sql);
      }
      if (to) {
        speakerWhere.push("datetime(n.created_at) < datetime(?)");
        speakerParams.push(to.sql);
      }

      result.by_speaker = this.db
        .prepare(
          `SELECT s.speaker_name AS speaker,
                  COUNT(*) AS segments,
                  SUM(CASE WHEN trim(s.text) = '' THEN 0
                           ELSE length(trim(s.text)) - length(replace(trim(s.text), ' ', '')) + 1 END) AS words
           FROM transcript_segments s
           JOIN notes n ON n.id = s.note_id
           WHERE ${[visibleNoteSql("n"), ...speakerWhere].join(" AND ")}
           GROUP BY s.speaker_name
           ORDER BY segments DESC
           LIMIT ?`
        )
        .all(...speakerParams, MAX_STATS_SPEAKERS);
    }

    return result;
  }

  searchTranscriptSegments(options = {}) {
    if (!this.db) throw new Error("Database not initialized");

    const {
      query = null,
      speaker = null,
      noteId = null,
      since = null,
      until = null,
      limit = 20,
      offset = 0,
      contextSegments = 0,
    } = options;

    const ftsQuery = query ? buildNoteSearchQuery(query) : "";
    if (query && !ftsQuery) {
      const error = new Error(`Search query has no searchable terms: ${query}`);
      error.code = "VALIDATION";
      throw error;
    }
    if (!ftsQuery && speaker == null && noteId == null) {
      const error = new Error("A query, speaker or note_id is required");
      error.code = "VALIDATION";
      throw error;
    }

    const { from, to } = resolveDateRange(since, until);
    const cappedLimit = Math.max(1, Math.min(Number(limit) || 20, MAX_SEGMENT_SEARCH_LIMIT));
    const cappedOffset = Math.max(0, Number(offset) || 0);
    const context = Math.max(0, Math.min(Number(contextSegments) || 0, MAX_SEGMENT_CONTEXT));

    const where = [];
    const params = [];

    if (ftsQuery) {
      where.push("transcript_segments_fts MATCH ?");
      params.push(ftsQuery);
    }
    if (speaker != null) {
      where.push("s.speaker_name = ?");
      params.push(speaker);
    }
    if (noteId != null) {
      where.push("s.note_id = ?");
      params.push(noteId);
    }
    if (from) {
      where.push(
        `((s.timestamp_kind = 'absolute' AND s.started_at_ms IS NOT NULL AND s.started_at_ms >= ?)
          OR ((s.timestamp_kind <> 'absolute' OR s.started_at_ms IS NULL) AND datetime(n.created_at) >= datetime(?)))`
      );
      params.push(from.ms, from.sql);
    }
    if (to) {
      where.push(
        `((s.timestamp_kind = 'absolute' AND s.started_at_ms IS NOT NULL AND s.started_at_ms < ?)
          OR ((s.timestamp_kind <> 'absolute' OR s.started_at_ms IS NULL) AND datetime(n.created_at) < datetime(?)))`
      );
      params.push(to.ms, to.sql);
    }

    const join = ftsQuery
      ? "JOIN transcript_segments_fts ON transcript_segments_fts.rowid = s.rowid"
      : "";
    const order = ftsQuery ? "ORDER BY transcript_segments_fts.rank" : "ORDER BY s.note_id, s.seq";

    const rows = this.db
      .prepare(
        `SELECT s.note_id, s.seq, s.speaker_id, s.speaker_name, s.text,
                s.offset_ms, s.started_at_ms, s.timestamp_kind, n.title AS note_title
         FROM transcript_segments s
         ${join}
         JOIN notes n ON n.id = s.note_id
         WHERE ${[visibleNoteSql("n"), ...where].join(" AND ")}
         ${order}
         LIMIT ? OFFSET ?`
      )
      .all(...params, cappedLimit, cappedOffset);

    const neighbours =
      context > 0
        ? this.db.prepare(
            `SELECT seq, speaker_name, text FROM transcript_segments
             WHERE note_id = ? AND seq >= ? AND seq <= ? AND seq <> ?
             ORDER BY seq`
          )
        : null;

    return rows.map((row) => {
      const text = row.text ?? "";
      const capped = text.length > MAX_SEGMENT_TEXT_CHARS;
      const result = {
        ...row,
        text: capped ? text.slice(0, MAX_SEGMENT_TEXT_CHARS) : text,
        truncated: capped,
        ...(from || to
          ? {
              date_filter_basis:
                row.timestamp_kind === "absolute" && row.started_at_ms != null
                  ? "segment_started_at"
                  : "note_created_at",
            }
          : {}),
      };

      if (neighbours) {
        const around = neighbours.all(row.note_id, row.seq - context, row.seq + context, row.seq);
        result.context = {
          before: around.filter((item) => item.seq < row.seq),
          after: around.filter((item) => item.seq > row.seq),
        };
      }

      return result;
    });
  }

  searchTranscriptions(query, limit = 50) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const ftsQuery = buildNoteSearchQuery(query);
      if (!ftsQuery) return [];
      return this.db
        .prepare(
          `
        SELECT t.*
        FROM transcriptions t
        JOIN transcriptions_fts ON transcriptions_fts.rowid = t.id
        WHERE transcriptions_fts MATCH ? AND t.deleted_at IS NULL
        ORDER BY transcriptions_fts.rank
        LIMIT ?
      `
        )
        .all(ftsQuery, limit);
    } catch (error) {
      debugLogger.error("Error searching transcriptions", { error: error.message }, "database");
      throw error;
    }
  }

  getUpcomingEvents(windowMinutes = 1440) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          "SELECT * FROM calendar_events WHERE ((datetime(start_time) > datetime('now') AND datetime(start_time) <= datetime('now', '+' || ? || ' minutes')) OR (datetime(start_time) <= datetime('now') AND datetime(end_time) > datetime('now'))) AND is_all_day = 0 AND status = 'confirmed' ORDER BY start_time ASC"
        )
        .all(windowMinutes);
    } catch (error) {
      debugLogger.error("Error getting upcoming events", { error: error.message }, "gcal");
      throw error;
    }
  }

  getCalendarEventById(eventId) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db.prepare("SELECT * FROM calendar_events WHERE id = ?").get(eventId) || null;
    } catch (error) {
      debugLogger.error("Error getting calendar event by id", { error: error.message }, "gcal");
      return null;
    }
  }

  getNoteByCalendarEventId(eventId, excludeNoteId = null) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const base = `SELECT * FROM notes WHERE calendar_event_id = ? AND ${visibleNoteSql()}`;
      if (excludeNoteId) {
        return this.db.prepare(`${base} AND id != ? LIMIT 1`).get(eventId, excludeNoteId) || null;
      }
      return this.db.prepare(`${base} LIMIT 1`).get(eventId) || null;
    } catch (error) {
      debugLogger.error(
        "Error getting note by calendar event id",
        { error: error.message },
        "notes"
      );
      return null;
    }
  }

  upsertContacts(contacts) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const transaction = this.db.transaction((list) => {
        const stmt = this.db.prepare(
          "INSERT INTO contacts (email, display_name, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(email) DO UPDATE SET display_name = COALESCE(excluded.display_name, contacts.display_name), updated_at = CURRENT_TIMESTAMP"
        );
        for (const c of list) {
          if (c.email) stmt.run(c.email.toLowerCase().trim(), c.displayName || null);
        }
      });
      transaction(contacts);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error upserting contacts", { error: error.message }, "database");
      throw error;
    }
  }

  searchContacts(query) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const pattern = `%${query || ""}%`;
      return this.db
        .prepare(
          "SELECT * FROM contacts WHERE email LIKE ? OR display_name LIKE ? ORDER BY display_name ASC, email ASC LIMIT 20"
        )
        .all(pattern, pattern);
    } catch (error) {
      debugLogger.error("Error searching contacts", { error: error.message }, "database");
      throw error;
    }
  }

  clearCalendarData() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const transaction = this.db.transaction(() => {
        this.db.prepare("DELETE FROM calendar_events").run();
        this.db.prepare("DELETE FROM google_calendars").run();
        this.db.prepare("DELETE FROM google_calendar_tokens").run();
      });
      transaction();
      return { success: true };
    } catch (error) {
      debugLogger.error("Error clearing calendar data", { error: error.message }, "gcal");
      throw error;
    }
  }

  updateCalendarSyncToken(calendarId, syncToken) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db
        .prepare("UPDATE google_calendars SET sync_token = ? WHERE id = ?")
        .run(syncToken, calendarId);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error updating sync token", { error: error.message }, "gcal");
      throw error;
    }
  }

  removeCalendarEvents(eventIds) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const placeholders = eventIds.map(() => "?").join(", ");
      this.db.prepare(`DELETE FROM calendar_events WHERE id IN (${placeholders})`).run(...eventIds);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error removing calendar events", { error: error.message }, "gcal");
      throw error;
    }
  }

  removeEventsFromDeselectedCalendars() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db
        .prepare(
          "DELETE FROM calendar_events WHERE calendar_id NOT IN (SELECT id FROM google_calendars WHERE is_selected = 1)"
        )
        .run();
      return { success: true };
    } catch (error) {
      debugLogger.error(
        "Error removing events from deselected calendars",
        { error: error.message },
        "gcal"
      );
      throw error;
    }
  }

  getMeetingsFolder() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return (
        this.db
          .prepare("SELECT id FROM folders WHERE name = 'Meetings' AND is_default = 1")
          .get() || null
      );
    } catch (error) {
      debugLogger.error("Error getting meetings folder", { error: error.message }, "gcal");
      throw error;
    }
  }

  cleanup() {
    try {
      if (this.db) {
        try {
          this.db.close();
        } catch (closeError) {
          debugLogger.error("Error closing database", { error: closeError.message }, "database");
        }
        this.db = null;
      }
      const dbPath = path.join(
        app.getPath("userData"),
        process.env.NODE_ENV === "development" ? "transcriptions-dev.db" : "transcriptions.db"
      );
      if (fs.existsSync(dbPath)) {
        fs.unlinkSync(dbPath);
      }
    } catch (error) {
      debugLogger.error("Error deleting database file", { error: error.message }, "database");
    }
  }
  getAgentConversationsWithPreview(limit = 50, offset = 0, includeArchived = false) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const archiveFilter = includeArchived
        ? "WHERE c.archived_at IS NOT NULL AND c.deleted_at IS NULL"
        : "WHERE c.archived_at IS NULL AND c.deleted_at IS NULL";
      return this.db
        .prepare(
          `SELECT c.id, c.title, c.created_at, c.updated_at, c.archived_at,
            COUNT(m.id) AS message_count,
            (SELECT content FROM agent_messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_message,
            (SELECT role FROM agent_messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_message_role
          FROM agent_conversations c
          LEFT JOIN agent_messages m ON m.conversation_id = c.id
          ${archiveFilter}
          GROUP BY c.id
          ORDER BY c.updated_at DESC
          LIMIT ? OFFSET ?`
        )
        .all(limit, offset);
    } catch (error) {
      debugLogger.error(
        "Error getting agent conversations with preview",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  searchAgentConversations(query, limit = 20) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const pattern = `%${query}%`;
      return this.db
        .prepare(
          `SELECT DISTINCT c.id, c.title, c.created_at, c.updated_at, c.archived_at,
            COUNT(m.id) AS message_count,
            (SELECT content FROM agent_messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_message,
            (SELECT role FROM agent_messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_message_role
          FROM agent_conversations c
          LEFT JOIN agent_messages m ON m.conversation_id = c.id
          LEFT JOIN agent_messages ms ON ms.conversation_id = c.id
          WHERE c.archived_at IS NULL AND c.deleted_at IS NULL
            AND (c.title LIKE ? OR ms.content LIKE ?)
          GROUP BY c.id
          ORDER BY c.updated_at DESC
          LIMIT ?`
        )
        .all(pattern, pattern, limit);
    } catch (error) {
      debugLogger.error(
        "Error searching agent conversations",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  archiveAgentConversation(id) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db
        .prepare("UPDATE agent_conversations SET archived_at = CURRENT_TIMESTAMP WHERE id = ?")
        .run(id);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error archiving agent conversation", { error: error.message }, "database");
      throw error;
    }
  }

  unarchiveAgentConversation(id) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db.prepare("UPDATE agent_conversations SET archived_at = NULL WHERE id = ?").run(id);
      return { success: true };
    } catch (error) {
      debugLogger.error(
        "Error unarchiving agent conversation",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  _normalizeEmail(email) {
    const trimmed = (email || "").trim().toLowerCase();
    return trimmed || null;
  }

  _findProfileByEmail(email) {
    const normalized = this._normalizeEmail(email);
    if (!normalized) return null;
    return this.db.prepare("SELECT * FROM speaker_profiles WHERE lower(email) = ?").get(normalized);
  }

  upsertSpeakerProfile(
    name,
    email,
    embeddingBuffer,
    profileId = null,
    { durationS = 0, noteId = null, speakerId = null } = {}
  ) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const normalizedEmail = this._normalizeEmail(email);
      let existing = profileId
        ? this.db.prepare("SELECT * FROM speaker_profiles WHERE id = ?").get(profileId)
        : null;
      if (!existing && normalizedEmail) {
        existing = this._findProfileByEmail(normalizedEmail);
      }
      const sample = { embeddingBuffer, durationS, noteId, speakerId };
      if (existing) {
        const finalEmail = normalizedEmail || existing.email || null;
        this.db.transaction(() => {
          this.db
            .prepare(
              "UPDATE speaker_profiles SET display_name = ?, email = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
            )
            .run(name, finalEmail, existing.id);
          this._addSpeakerProfileSample(existing.id, sample);
          this._rebuildSpeakerProfile(existing.id);
        })();
        const resolved = this.db
          .prepare("SELECT * FROM speaker_profiles WHERE id = ?")
          .get(existing.id);
        if (normalizedEmail) {
          const collision = this.db
            .prepare("SELECT * FROM speaker_profiles WHERE lower(email) = ? AND id != ?")
            .get(normalizedEmail, existing.id);
          if (collision) {
            return this.mergeSpeakerProfiles(resolved, collision);
          }
        }
        return resolved;
      }
      const createdId = this.db.transaction(() => {
        const result = this.db
          .prepare(
            "INSERT INTO speaker_profiles (display_name, email, embedding, model_id) VALUES (?, ?, ?, ?)"
          )
          .run(name, normalizedEmail, embeddingBuffer, SPEAKER_MODEL_ID);
        this._addSpeakerProfileSample(result.lastInsertRowid, sample);
        this._rebuildSpeakerProfile(result.lastInsertRowid);
        return result.lastInsertRowid;
      })();
      return this.db.prepare("SELECT * FROM speaker_profiles WHERE id = ?").get(createdId);
    } catch (error) {
      debugLogger.error("Error upserting speaker profile", { error: error.message }, "database");
      throw error;
    }
  }

  _addSpeakerProfileSample(profileId, { embeddingBuffer, durationS, noteId, speakerId }) {
    if (noteId != null && speakerId != null) {
      this.db
        .prepare(
          "DELETE FROM speaker_profile_samples WHERE profile_id = ? AND note_id = ? AND speaker_id = ?"
        )
        .run(profileId, noteId, speakerId);
    }
    this.db
      .prepare(
        "INSERT INTO speaker_profile_samples (profile_id, embedding, duration_s, note_id, speaker_id, model_id) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(
        profileId,
        embeddingBuffer,
        Number.isFinite(durationS) && durationS > 0 ? durationS : 0,
        noteId,
        speakerId,
        SPEAKER_MODEL_ID
      );
  }

  _rebuildSpeakerProfile(profileId) {
    this.db
      .prepare(
        `DELETE FROM speaker_profile_samples
          WHERE profile_id = ?
            AND id NOT IN (
              SELECT id FROM speaker_profile_samples
               WHERE profile_id = ? ORDER BY id DESC LIMIT ?
            )`
      )
      .run(profileId, profileId, MAX_PROFILE_SAMPLES);

    const samples = this.db
      .prepare(
        "SELECT embedding, duration_s FROM speaker_profile_samples WHERE profile_id = ? AND model_id = ? ORDER BY id"
      )
      .all(profileId, SPEAKER_MODEL_ID);
    const totalSpeechS = samples.reduce((sum, s) => sum + s.duration_s, 0);

    if (!samples.length) {
      this.db.prepare("DELETE FROM speaker_profiles WHERE id = ?").run(profileId);
      return;
    }

    const vectors = samples.map((s) =>
      l2Normalize(
        new Float32Array(s.embedding.buffer, s.embedding.byteOffset, s.embedding.byteLength / 4)
      )
    );
    const dim = vectors[0].length;
    const weights = samples.map((s) => (s.duration_s > 0 ? s.duration_s : 1));
    const sum = new Float32Array(dim);
    vectors.forEach((v, index) => {
      if (v.length !== dim) {
        throw new RangeError(`Speaker sample dimension mismatch: ${v.length} vs ${dim}`);
      }
      for (let i = 0; i < dim; i++) sum[i] += v[i] * weights[index];
    });
    const profileVector = l2Normalize(sum);

    this.db
      .prepare(
        "UPDATE speaker_profiles SET embedding = ?, sample_count = ?, total_speech_s = ?, model_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      )
      .run(
        Buffer.from(profileVector.buffer),
        samples.length,
        totalSpeechS,
        SPEAKER_MODEL_ID,
        profileId
      );
  }

  removeSpeakerProfileSample(profileId, noteId, speakerId) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this.db.transaction(() => {
        this.db
          .prepare(
            "DELETE FROM speaker_profile_samples WHERE profile_id = ? AND note_id = ? AND speaker_id = ?"
          )
          .run(profileId, noteId, speakerId);
        this._rebuildSpeakerProfile(profileId);
      })();
    } catch (error) {
      debugLogger.error(
        "Error removing speaker profile sample",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  getSpeakerProfileSamples(profileId) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          "SELECT id, profile_id, duration_s, note_id, speaker_id, model_id, created_at FROM speaker_profile_samples WHERE profile_id = ? ORDER BY id"
        )
        .all(profileId);
    } catch (error) {
      debugLogger.error(
        "Error getting speaker profile samples",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  findSpeakerProfileByEmail(email) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this._findProfileByEmail(email) ?? null;
    } catch (error) {
      debugLogger.error(
        "Error finding speaker profile by email",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  findSpeakerProfilesByName(displayName) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const wantedName = peopleResolver.normalizeName(displayName);
      if (!wantedName) return [];
      return this.db
        .prepare("SELECT * FROM speaker_profiles WHERE model_id = ?")
        .all(SPEAKER_MODEL_ID)
        .filter((profile) => peopleResolver.normalizeName(profile.display_name) === wantedName);
    } catch (error) {
      debugLogger.error(
        "Error finding speaker profiles by name",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  attachEmailToProfile(profileId, email) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const normalizedEmail = this._normalizeEmail(email);
      const profile = this.db.prepare("SELECT * FROM speaker_profiles WHERE id = ?").get(profileId);
      if (!profile) throw new Error(`Speaker profile ${profileId} not found`);

      if (!normalizedEmail) {
        this.db
          .prepare(
            "UPDATE speaker_profiles SET email = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
          )
          .run(profileId);
        return this.db.prepare("SELECT * FROM speaker_profiles WHERE id = ?").get(profileId);
      }

      const collision = this._findProfileByEmail(normalizedEmail);
      if (collision && collision.id !== profileId) {
        return this.mergeSpeakerProfiles(collision, profile);
      }

      this.db
        .prepare(
          "UPDATE speaker_profiles SET email = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
        )
        .run(normalizedEmail, profileId);
      return this.db.prepare("SELECT * FROM speaker_profiles WHERE id = ?").get(profileId);
    } catch (error) {
      debugLogger.error(
        "Error attaching email to speaker profile",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  mergeSpeakerProfiles(a, b) {
    const winner = (a.sample_count || 0) >= (b.sample_count || 0) ? a : b;
    const loser = winner === a ? b : a;

    const finalEmail = winner.email || loser.email || null;
    const finalName = winner.display_name || loser.display_name;

    const relabelled = this.db
      .prepare(
        "SELECT DISTINCT note_id FROM speaker_mappings WHERE profile_id = ? OR profile_id = ?"
      )
      .all(winner.id, loser.id)
      .filter((row) => isVisibleNote(this.getNote(row.note_id)));

    for (const row of relabelled) this._ensureSpeakerNamesRecord(row.note_id);

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM speaker_profile_samples
            WHERE profile_id = ?
              AND note_id IS NOT NULL AND speaker_id IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM speaker_profile_samples kept
                 WHERE kept.profile_id = ?
                   AND kept.note_id = speaker_profile_samples.note_id
                   AND kept.speaker_id = speaker_profile_samples.speaker_id
              )`
        )
        .run(loser.id, winner.id);
      this.db
        .prepare("UPDATE speaker_profile_samples SET profile_id = ? WHERE profile_id = ?")
        .run(winner.id, loser.id);
      this.db
        .prepare(
          "UPDATE speaker_profiles SET display_name = ?, email = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
        )
        .run(finalName, finalEmail, winner.id);
      this.db
        .prepare(
          "UPDATE speaker_mappings SET profile_id = ?, display_name = ?, confidence = NULL WHERE profile_id = ?"
        )
        .run(winner.id, finalName, loser.id);
      this.db.prepare("DELETE FROM speaker_profiles WHERE id = ?").run(loser.id);
      this._rebuildSpeakerProfile(winner.id);
    });
    tx();

    for (const row of relabelled) {
      this._markTranscriptDirty(row.note_id);
      this._speakerLabelsChanged(row.note_id);
    }

    return this.db.prepare("SELECT * FROM speaker_profiles WHERE id = ?").get(winner.id);
  }

  getSpeakerProfiles(includeEmbedding = false) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const query = includeEmbedding
        ? "SELECT * FROM speaker_profiles WHERE model_id = ?"
        : `SELECT id, display_name, email, sample_count, created_at, updated_at
           FROM speaker_profiles WHERE model_id = ?`;
      return this.db.prepare(query).all(SPEAKER_MODEL_ID);
    } catch (error) {
      debugLogger.error("Error getting speaker profiles", { error: error.message }, "database");
      throw error;
    }
  }

  setSpeakerMapping(noteId, speakerId, profileId, displayName, provenance) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const origin = provenance?.origin;
      if (!SPEAKER_MAPPING_ORIGINS.has(origin)) {
        throw new Error(
          `setSpeakerMapping requires origin of ${[...SPEAKER_MAPPING_ORIGINS].join(", ")}, got ${String(origin)}`
        );
      }
      const confidence = origin === "auto" ? (provenance.confidence ?? null) : null;
      this._ensureSpeakerNamesRecord(noteId);
      this.db
        .prepare(
          "INSERT OR REPLACE INTO speaker_mappings (note_id, speaker_id, profile_id, display_name, origin, confidence) VALUES (?, ?, ?, ?, ?, ?)"
        )
        .run(noteId, speakerId, profileId, displayName, origin, confidence);
      this._markTranscriptDirty(noteId);
      this._speakerLabelsChanged(noteId);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error setting speaker mapping", { error: error.message }, "database");
      throw error;
    }
  }

  onSpeakerLabelsChanged(listener) {
    this._speakerLabelListeners.add(listener);
    return () => this._speakerLabelListeners.delete(listener);
  }

  _speakerLabelsChanged(noteId) {
    if (noteId == null || this._speakerLabelListeners.size === 0) return;
    if (this._pendingLabelEmits.has(noteId)) return;
    this._pendingLabelEmits.add(noteId);
    setImmediate(() => {
      this._pendingLabelEmits.delete(noteId);
      if (!this.db) return;
      for (const listener of [...this._speakerLabelListeners]) {
        try {
          listener(noteId);
        } catch (error) {
          debugLogger.warn(
            "A speaker label listener failed",
            { noteId, error: error.message },
            "notes"
          );
        }
      }
    });
  }

  _speakerNamesYouLabel() {
    try {
      return require("./i18nMain").i18nMain.t("transcript.speaker.you");
    } catch {
      return "You";
    }
  }

  _ensureSpeakerNamesRecord(noteId) {
    try {
      const head = this.db
        .prepare(
          "SELECT enhanced_speaker_names, enhanced_content, title_generated_hash FROM notes WHERE id = ?"
        )
        .get(noteId);
      if (!head || parseSpeakerNamesRecord(head.enhanced_speaker_names)) return;
      const hasNotes =
        String(head.enhanced_content ?? "").trim() !== "" || head.title_generated_hash != null;
      if (!hasNotes) return;
      const { transcript } = this.db
        .prepare("SELECT transcript FROM notes WHERE id = ?")
        .get(noteId);
      const segments = this._parseSegments(transcript);
      const mappings = {};
      for (const mapping of this.getSpeakerMappings(noteId)) {
        mappings[mapping.speaker_id] = mapping.display_name;
      }
      const record = captureSpeakerNames(segments, mappings, this._speakerNamesYouLabel());
      this.db
        .prepare("UPDATE notes SET enhanced_speaker_names = ? WHERE id = ?")
        .run(JSON.stringify(record), noteId);
    } catch (error) {
      debugLogger.warn(
        "Could not record the speaker names a note was written with",
        { noteId, error: error.message },
        "notes"
      );
    }
  }

  _parseSegments(transcript) {
    if (typeof transcript !== "string" || !transcript.trimStart().startsWith("[")) return [];
    try {
      const parsed = JSON.parse(transcript);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  setNoteSpeakerNames(noteId, record) {
    this.db
      .prepare("UPDATE notes SET enhanced_speaker_names = ? WHERE id = ?")
      .run(record == null ? null : JSON.stringify(record), noteId);
  }

  setTitleGeneratedHash(noteId, hash) {
    this.db.prepare("UPDATE notes SET title_generated_hash = ? WHERE id = ?").run(hash, noteId);
  }

  applySpeakerNameSync(noteId, update) {
    const info = this.db
      .prepare(
        `UPDATE notes
            SET enhanced_content = ?, title = ?, enhanced_generated_hash = ?,
                title_generated_hash = ?, enhanced_speaker_names = ?
          WHERE id = ? AND enhanced_content IS ? AND title IS ?`
      )
      .run(
        update.content,
        update.title,
        update.generatedHash,
        update.titleGeneratedHash,
        JSON.stringify(update.record),
        noteId,
        update.expectedContent,
        update.expectedTitle
      );
    return info.changes === 1;
  }

  reanchorSpeakerNames(noteId, oldTranscript, newTranscript) {
    try {
      const stored = this.db
        .prepare("SELECT enhanced_speaker_names FROM notes WHERE id = ?")
        .get(noteId);
      const record = parseSpeakerNamesRecord(stored?.enhanced_speaker_names);
      if (!record) return;
      const next = reanchorBySpeakerId(
        record,
        this._parseSegments(oldTranscript),
        this._parseSegments(newTranscript)
      );
      this.setNoteSpeakerNames(noteId, next);
    } catch (error) {
      debugLogger.warn(
        "Could not re-anchor the speaker names after a retranscription",
        { noteId, error: error.message },
        "notes"
      );
    }
  }

  writeRetranscribedTranscript(noteId, transcript, extraFields = {}) {
    return this.db.transaction(() => {
      const before = this.db.prepare("SELECT transcript FROM notes WHERE id = ?").get(noteId);
      const result = this.updateNote(noteId, { ...extraFields, transcript });
      if (result.success) this.reanchorSpeakerNames(noteId, before?.transcript, transcript);
      return result;
    })();
  }

  // The dirty-note queue drains 3 notes every 5 seconds, so an agent verifying
  // its own rename read the old speaker_name back for up to 5s -- and ~5*N/3
  // seconds after a profile-wide rename over N notes.
  _reindexTranscriptNow(noteId) {
    this._markTranscriptDirty(noteId);
    try {
      const { reshredNote } = require("./transcriptSegmentIndex.js");
      reshredNote(this.db, noteId);
      this._dirtyTranscriptNotes.delete(Number(noteId));
    } catch (error) {
      debugLogger.warn(
        "Could not refresh the transcript index after a rename; the background drain will retry",
        { noteId, error: error.message },
        "database"
      );
    }
  }

  _renameSpeakerInTranscript(noteId, speakerId, displayName) {
    const note = this.getNote(noteId);
    if (!note?.transcript) return false;
    let segments;
    try {
      segments = JSON.parse(note.transcript);
    } catch {
      return false;
    }
    if (!Array.isArray(segments)) return false;

    let changed = false;
    const next = segments.map((segment) => {
      if (segment?.speaker !== speakerId) return segment;
      changed = true;
      return lockTranscriptSpeaker(
        segment,
        {
          speakerName: displayName,
          speakerIsPlaceholder: false,
          suggestedName: undefined,
          suggestedProfileId: undefined,
        },
        "agent"
      );
    });
    if (!changed) return false;

    this.updateNoteTranscriptKeepingUpdatedAt(noteId, JSON.stringify(next));
    return true;
  }

  // A speaker the note has never seen is a hallucinated or stale id, not a
  // rename. Writing the mapping row anyway reported success, left a row nothing
  // referenced, and perturbed computeTranscriptHash into a pointless reshred.
  _noteHasSpeaker(noteId, speakerId) {
    const inEmbeddings = this.db
      .prepare("SELECT 1 FROM note_speaker_embeddings WHERE note_id = ? AND speaker_id = ? LIMIT 1")
      .get(noteId, speakerId);
    if (inEmbeddings) return true;
    const inMappings = this.db
      .prepare("SELECT 1 FROM speaker_mappings WHERE note_id = ? AND speaker_id = ? LIMIT 1")
      .get(noteId, speakerId);
    if (inMappings) return true;

    const note = this.getNote(noteId);
    if (!note?.transcript) return false;
    try {
      const segments = JSON.parse(note.transcript);
      return Array.isArray(segments) && segments.some((seg) => seg?.speaker === speakerId);
    } catch {
      return false;
    }
  }

  renameNoteSpeaker(noteId, speakerId, displayName) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      if (!this._noteHasSpeaker(noteId, speakerId)) {
        throw new Error(`Note ${noteId} has no speaker ${speakerId}`);
      }
      const existing = this.getSpeakerMappings(noteId).find((m) => m.speaker_id === speakerId);
      const segmentsChanged = this.db.transaction(() => {
        this.setSpeakerMapping(noteId, speakerId, existing?.profile_id ?? null, displayName, {
          origin: "agent",
        });
        return this._renameSpeakerInTranscript(noteId, speakerId, displayName);
      })();
      this._reindexTranscriptNow(noteId);
      return { success: true, noteId, segmentsChanged };
    } catch (error) {
      debugLogger.error(
        "Error renaming a note speaker",
        { noteId, speakerId, error: error.message },
        "database"
      );
      throw error;
    }
  }

  renameSpeakerProfileEverywhere(profileId, displayName) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      // A note in the trash must not be rewritten, nor counted in the figure
      // the caller reports back to the user.
      const targets = this.db
        .prepare(
          `SELECT sm.note_id, sm.speaker_id
             FROM speaker_mappings sm
             JOIN notes n ON n.id = sm.note_id
            WHERE sm.profile_id = ? AND ${visibleNoteSql("n")}`
        )
        .all(profileId);

      // One transaction: a failure part-way used to leave the profile and every
      // mapping row renamed with an arbitrary prefix of transcripts not.
      const noteIds = this.db.transaction(() => {
        for (const noteId of new Set(targets.map((target) => target.note_id))) {
          this._ensureSpeakerNamesRecord(noteId);
        }
        this.db
          .prepare(
            "UPDATE speaker_profiles SET display_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
          )
          .run(displayName, profileId);
        this.db
          .prepare(
            `UPDATE speaker_mappings SET display_name = ?, origin = 'agent', confidence = NULL
              WHERE profile_id = ?
                AND note_id IN (SELECT id FROM notes WHERE ${visibleNoteSql()})`
          )
          .run(displayName, profileId);

        const touched = new Set();
        for (const target of targets) {
          this._renameSpeakerInTranscript(target.note_id, target.speaker_id, displayName);
          touched.add(target.note_id);
        }
        return [...touched];
      })();

      for (const noteId of noteIds) {
        this._reindexTranscriptNow(noteId);
        this._speakerLabelsChanged(noteId);
      }

      return { success: true, notesChanged: noteIds.length, noteIds };
    } catch (error) {
      debugLogger.error(
        "Error renaming a speaker profile",
        { profileId, error: error.message },
        "database"
      );
      throw error;
    }
  }

  getSpeakerMappings(noteId) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db.prepare("SELECT * FROM speaker_mappings WHERE note_id = ?").all(noteId);
    } catch (error) {
      debugLogger.error("Error getting speaker mappings", { error: error.message }, "database");
      throw error;
    }
  }

  saveNoteSpeakerEmbeddings(noteId, embeddings, speechSecondsBySpeaker = {}) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const transaction = this.db.transaction((entries) => {
        const stmt = this.db.prepare(
          "INSERT OR REPLACE INTO note_speaker_embeddings (note_id, speaker_id, embedding, model_id, speech_s) VALUES (?, ?, ?, ?, ?)"
        );
        for (const [speakerId, embedding] of entries) {
          const speechS = speechSecondsBySpeaker?.[speakerId];
          stmt.run(
            noteId,
            speakerId,
            toEmbeddingBlob(embedding),
            SPEAKER_MODEL_ID,
            Number.isFinite(speechS) ? speechS : null
          );
        }
      });
      transaction(Object.entries(embeddings));
      return { success: true };
    } catch (error) {
      debugLogger.error(
        "Error saving note speaker embeddings",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  // Rows for speakers that a re-transcription dropped keep the note looking unmapped
  // forever and let retroactive mapping mint mappings for ids no longer in the transcript.
  pruneNoteSpeakerEmbeddings(noteId, keepSpeakerIds) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      const keep = [...(keepSpeakerIds || [])];
      const placeholders = keep.map(() => "?").join(", ");
      const sql = keep.length
        ? `DELETE FROM note_speaker_embeddings WHERE note_id = ? AND speaker_id NOT IN (${placeholders})`
        : "DELETE FROM note_speaker_embeddings WHERE note_id = ?";
      this.db.prepare(sql).run(noteId, ...keep);
      return { success: true };
    } catch (error) {
      debugLogger.error(
        "Error pruning note speaker embeddings",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  getNoteSpeakerEmbeddings(noteId) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare("SELECT * FROM note_speaker_embeddings WHERE note_id = ? AND model_id = ?")
        .all(noteId, SPEAKER_MODEL_ID);
    } catch (error) {
      debugLogger.error(
        "Error getting note speaker embeddings",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  getNotesWithUnmappedSpeakers() {
    try {
      if (!this.db) throw new Error("Database not initialized");
      return this.db
        .prepare(
          `SELECT DISTINCT nse.note_id
          FROM note_speaker_embeddings nse
          JOIN notes n ON n.id = nse.note_id AND ${visibleNoteSql("n")}
          LEFT JOIN speaker_mappings sm ON nse.note_id = sm.note_id AND nse.speaker_id = sm.speaker_id
          WHERE sm.note_id IS NULL`
        )
        .all()
        .map((row) => row.note_id);
    } catch (error) {
      debugLogger.error(
        "Error getting notes with unmapped speakers",
        { error: error.message },
        "database"
      );
      throw error;
    }
  }

  removeSpeakerMapping(noteId, speakerId) {
    try {
      if (!this.db) throw new Error("Database not initialized");
      this._ensureSpeakerNamesRecord(noteId);
      this.db
        .prepare("DELETE FROM speaker_mappings WHERE note_id = ? AND speaker_id = ?")
        .run(noteId, speakerId);
      this._markTranscriptDirty(noteId);
      this._speakerLabelsChanged(noteId);
      return { success: true };
    } catch (error) {
      debugLogger.error("Error removing speaker mapping", { error: error.message }, "database");
      throw error;
    }
  }

  getMeetingTypes() {
    if (!this.db) throw new Error("Database not initialized");
    return this.db.prepare("SELECT * FROM meeting_types ORDER BY is_builtin DESC, name ASC").all();
  }

  getMeetingType(id) {
    if (!this.db) throw new Error("Database not initialized");
    return this.db.prepare("SELECT * FROM meeting_types WHERE id = ?").get(id);
  }

  createMeetingType(name, template) {
    if (!this.db) throw new Error("Database not initialized");
    const result = this.db
      .prepare("INSERT INTO meeting_types (name, template, is_builtin) VALUES (?, ?, 0)")
      .run(name, template);
    return this.getMeetingType(result.lastInsertRowid);
  }

  updateMeetingType(id, updates) {
    if (!this.db) throw new Error("Database not initialized");
    const type = this.getMeetingType(id);
    if (!type) return null;
    if (type.is_builtin) throw new Error("Cannot edit built-in meeting types");

    const allowedFields = ["name", "template"];
    const fields = [];
    const values = [];
    for (const [key, value] of Object.entries(updates)) {
      if (allowedFields.includes(key) && value !== undefined) {
        fields.push(`${key} = ?`);
        values.push(value);
      }
    }
    if (fields.length === 0) return type;
    fields.push("updated_at = CURRENT_TIMESTAMP");
    values.push(id);
    this.db.prepare(`UPDATE meeting_types SET ${fields.join(", ")} WHERE id = ?`).run(...values);
    return this.getMeetingType(id);
  }

  deleteMeetingType(id) {
    if (!this.db) throw new Error("Database not initialized");
    const type = this.getMeetingType(id);
    if (!type) return { success: false };
    if (type.is_builtin) throw new Error("Cannot delete built-in meeting types");
    this.db.prepare("UPDATE notes SET meeting_type_id = NULL WHERE meeting_type_id = ?").run(id);
    this.db.prepare("DELETE FROM meeting_types WHERE id = ?").run(id);
    return { success: true };
  }

  autoMapMeetingType(eventTitle) {
    if (!eventTitle || !this.db) return null;
    const types = this.db
      .prepare(
        "SELECT * FROM meeting_types WHERE keyword_rules IS NOT NULL AND keyword_rules != '[]'"
      )
      .all();
    const lowerTitle = eventTitle.toLowerCase();
    for (const type of types) {
      try {
        const keywords = JSON.parse(type.keyword_rules);
        if (keywords.some((kw) => lowerTitle.includes(kw.toLowerCase()))) {
          return type.id;
        }
      } catch {
        continue;
      }
    }
    return null;
  }
}

DatabaseManager.USER_CONTEXT_DDL = USER_CONTEXT_DDL;

module.exports = DatabaseManager;
DatabaseManager.HIDDEN_FREEZE_EXEMPT = HIDDEN_FREEZE_EXEMPT;
