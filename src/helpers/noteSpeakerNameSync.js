const debugLogger = require("./debugLogger");
const { digestGeneratedNotes } = require("./generatedNotesDigest");
const { visibleNoteSql, isVisibleNote } = require("./noteVisibility");
const {
  parseRecord,
  planRenames,
  advanceRecord,
  pairsBetween,
  rewriteSpeakerNames,
  recordLabels,
  sourceFingerprint,
} = require("./noteSpeakerNames");

const SYNC_BATCH = 5;
const STARTUP_PACE_MS = 50;
const MAX_BASES_PER_NOTE = 8;
const MAX_NOTES_WITH_BASES = 200;

const pacedTimeout = (fn) => {
  const timer = setTimeout(fn, STARTUP_PACE_MS);
  timer.unref?.();
};

class NoteSpeakerNameSync {
  constructor({
    databaseManager,
    notifyNoteChanged = () => {},
    youLabel = () => "You",
    schedule = (fn) => setImmediate(fn),
    pace = pacedTimeout,
    batchSize = SYNC_BATCH,
  }) {
    this._dbm = databaseManager;
    this._notifyNoteChanged = notifyNoteChanged;
    this._youLabel = youLabel;
    this._schedule = schedule;
    this._pace = pace;
    this._batchSize = batchSize;
    this._startupQueue = [];
    this._startupHead = 0;
    this._startupRunning = false;
    this._pending = new Map();
    this._draining = false;
    this._bases = new Map();
    this._retried = new Set();
  }

  digest(content) {
    return digestGeneratedNotes(content ?? "");
  }

  request(noteId, { refreshAnchors = true } = {}) {
    if (noteId == null) return;
    const previous = this._pending.get(noteId);
    this._pending.set(noteId, previous === undefined ? refreshAnchors : previous || refreshAnchors);
    if (this._draining) return;
    this._draining = true;
    this._schedule(() => this._drain());
  }

  _drain() {
    if (!this._dbm.db) {
      this._pending.clear();
      this._draining = false;
      return;
    }
    const batch = [];
    for (const entry of this._pending) {
      batch.push(entry);
      if (batch.length >= this._batchSize) break;
    }
    for (const [noteId, refreshAnchors] of batch) {
      this._pending.delete(noteId);
      try {
        const result = this.sync(noteId, { refreshAnchors });
        if (result.status === "conflict" && !this._retried.has(noteId)) {
          this._retried.add(noteId);
          this._pending.set(noteId, refreshAnchors);
        } else {
          this._retried.delete(noteId);
        }
      } catch (error) {
        debugLogger.warn(
          "Speaker name sync failed for a note",
          { noteId, error: error.message },
          "notes"
        );
      }
    }
    if (this._pending.size > 0) {
      this._schedule(() => this._drain());
    } else {
      this._draining = false;
    }
  }

  runStartupPass() {
    try {
      const rows = this._dbm.db
        .prepare(
          `SELECT id FROM notes WHERE enhanced_speaker_names IS NOT NULL AND ${visibleNoteSql()}`
        )
        .all();
      for (const row of rows) this._startupQueue.push(row.id);
      if (!this._startupRunning && this._startupQueue.length > this._startupHead) {
        this._startupRunning = true;
        this._pace(() => this._startupTick());
      }
      return rows.length;
    } catch (error) {
      debugLogger.warn("Speaker name startup pass failed", { error: error.message }, "notes");
      return 0;
    }
  }

  _startupTick() {
    if (!this._dbm.db) {
      this._startupQueue = [];
      this._startupHead = 0;
      this._startupRunning = false;
      return;
    }
    for (let done = 0; done < this._batchSize; done += 1) {
      if (this._startupHead >= this._startupQueue.length) break;
      this._startupStep(this._startupQueue[this._startupHead]);
      this._startupHead += 1;
    }
    if (this._startupHead < this._startupQueue.length) {
      this._pace(() => this._startupTick());
      return;
    }
    this._startupQueue = [];
    this._startupHead = 0;
    this._startupRunning = false;
  }

  _startupStep(noteId) {
    try {
      const row = this._dbm.db
        .prepare(
          `SELECT transcript, enhanced_speaker_names FROM notes WHERE id = ? AND ${visibleNoteSql()}`
        )
        .get(noteId);
      const record = row && parseRecord(row.enhanced_speaker_names);
      if (!record) return;
      const fingerprint = sourceFingerprint(
        row.transcript,
        this._mappingsFor(noteId),
        this._youLabel()
      );
      if (record.fp === fingerprint) return;
      this.sync(noteId, { refreshAnchors: false });
    } catch (error) {
      debugLogger.warn(
        "Speaker name sync failed for a note",
        { noteId, error: error.message },
        "notes"
      );
    }
  }

  forgetBases(noteId) {
    this._bases.delete(noteId);
  }

  _rememberBase(noteId, base) {
    const list = this._bases.get(noteId) || [];
    this._bases.delete(noteId);
    list.push(base);
    while (list.length > MAX_BASES_PER_NOTE) list.shift();
    this._bases.set(noteId, list);
    while (this._bases.size > MAX_NOTES_WITH_BASES) {
      this._bases.delete(this._bases.keys().next().value);
    }
  }

  basesFor(noteId) {
    return this._bases.get(noteId) || [];
  }

  _readNote(noteId) {
    return this._dbm.db
      .prepare(
        `SELECT id, title, enhanced_content, enhanced_generated_hash, title_generated_hash,
                enhanced_speaker_names, transcript, deleted_at, combined_into_note_id
           FROM notes WHERE id = ?`
      )
      .get(noteId);
  }

  _mappingsFor(noteId) {
    const mappings = {};
    for (const row of this._dbm.getSpeakerMappings(noteId)) {
      mappings[row.speaker_id] = row.display_name;
    }
    return mappings;
  }

  sync(noteId, { refreshAnchors = true } = {}) {
    let outcome = { status: "noop" };
    this._dbm.db.transaction(() => {
      outcome = this._syncInTransaction(noteId, refreshAnchors);
    })();
    if (outcome.changed) {
      const note = this._dbm.getNote(noteId);
      if (note) {
        try {
          this._notifyNoteChanged(note);
        } catch (error) {
          debugLogger.warn(
            "Could not announce a speaker name sync",
            { noteId, error: error.message },
            "notes"
          );
        }
      }
    }
    return { status: outcome.status, skipped: outcome.skipped, changed: Boolean(outcome.changed) };
  }

  _syncInTransaction(noteId, refreshAnchors) {
    const row = this._readNote(noteId);
    if (!isVisibleNote(row)) return { status: "missing" };
    const record = parseRecord(row.enhanced_speaker_names);
    if (!record) return { status: "no-record" };

    const segments = this._dbm._parseSegments(row.transcript);
    const mappings = this._mappingsFor(noteId);
    const youLabel = this._youLabel();
    const fp = sourceFingerprint(row.transcript, mappings, youLabel);
    const plan = planRenames(record, segments, mappings, youLabel);
    const skipped = { ...plan.skipped, tooLarge: 0 };

    if (plan.pairs.length === 0) {
      const settled = advanceRecord(record, plan, segments);
      const next = refreshAnchors ? { ...settled, fp } : { ...record, fp };
      if (JSON.stringify(next) !== JSON.stringify(record)) {
        this._dbm.setNoteSpeakerNames(noteId, next);
      }
      return { status: "no-pairs", skipped };
    }

    const protectedNames = recordLabels(record, advanceRecord(record, plan, segments));
    const contentBefore = row.enhanced_content;
    const contentResult =
      typeof contentBefore === "string" && contentBefore
        ? rewriteSpeakerNames(contentBefore, plan.pairs, { protectedNames })
        : null;

    const titleIsGenerated =
      row.title_generated_hash != null &&
      typeof row.title === "string" &&
      digestGeneratedNotes(row.title) === row.title_generated_hash;
    const titleResult = titleIsGenerated
      ? rewriteSpeakerNames(row.title, plan.pairs, { plain: true, protectedNames })
      : null;

    const heldFroms = [...(contentResult?.heldFroms || []), ...(titleResult?.heldFroms || [])];
    if (heldFroms.length > 0) {
      skipped.tooLarge =
        (contentResult?.skipped.tooLarge || 0) + (titleResult?.skipped.tooLarge || 0);
      debugLogger.warn(
        "Speaker name rewrite skipped: text is over the size cap",
        {
          noteId,
          length: Math.max(String(contentBefore ?? "").length, String(row.title ?? "").length),
        },
        "notes"
      );
      return { status: "deferred", skipped };
    }

    const content = contentResult ? contentResult.text : contentBefore;
    const title = titleResult ? titleResult.text : row.title;
    const contentChanged = content !== contentBefore;
    const titleChanged = title !== row.title;
    const next = { ...advanceRecord(record, plan, segments), fp };

    const contentWasGenerated =
      contentChanged &&
      row.enhanced_generated_hash != null &&
      digestGeneratedNotes(contentBefore) === row.enhanced_generated_hash;
    const applied = this._dbm.applySpeakerNameSync(noteId, {
      expectedContent: contentBefore,
      expectedTitle: row.title,
      content,
      title,
      generatedHash: contentWasGenerated
        ? digestGeneratedNotes(content)
        : row.enhanced_generated_hash,
      titleGeneratedHash: titleChanged ? digestGeneratedNotes(title) : row.title_generated_hash,
      record: next,
    });
    if (!applied) return { status: "conflict", skipped };
    if (contentChanged) {
      this._rememberBase(noteId, { digest: this.digest(contentBefore), record });
    }
    return {
      status: "synced",
      skipped,
      changed: contentChanged || titleChanged,
    };
  }

  rebaseIncoming(noteId, content, baseDigest, { plain = false } = {}) {
    const unchanged = { content, rebased: false };
    if (typeof content !== "string") return unchanged;
    try {
      const row = this._dbm.db
        .prepare("SELECT enhanced_content, enhanced_speaker_names FROM notes WHERE id = ?")
        .get(noteId);
      if (!row) return unchanged;
      const current = parseRecord(row.enhanced_speaker_names);
      if (!current) return unchanged;
      if (!baseDigest) return this._rebaseWithoutBase(noteId, content, current, plain);
      if (this.digest(row.enhanced_content) === baseDigest) return unchanged;
      const base = [...this.basesFor(noteId)]
        .reverse()
        .find((entry) => entry.digest === baseDigest);
      if (!base) return unchanged;
      const pairs = pairsBetween(base.record, current);
      if (pairs.length === 0) return unchanged;
      const rewritten = rewriteSpeakerNames(content, pairs, {
        plain,
        protectedNames: recordLabels(base.record, current),
      }).text;
      return { content: rewritten, rebased: rewritten !== content };
    } catch (error) {
      debugLogger.warn(
        "Could not rebase a stale note save, writing it as sent",
        { noteId, error: error.message },
        "notes"
      );
      return unchanged;
    }
  }

  _rebaseWithoutBase(noteId, content, current, plain) {
    const currentLabels = new Set(recordLabels(current));
    for (const base of [...this.basesFor(noteId)].reverse()) {
      const pairs = pairsBetween(base.record, current).filter(
        (pair) => !currentLabels.has(pair.from)
      );
      if (pairs.length === 0) continue;
      const rewritten = rewriteSpeakerNames(content, pairs, {
        plain,
        protectedNames: recordLabels(base.record, current),
      }).text;
      if (rewritten !== content) return { content: rewritten, rebased: true };
    }
    return { content, rebased: false };
  }
}

module.exports = NoteSpeakerNameSync;
module.exports.SYNC_BATCH = SYNC_BATCH;
