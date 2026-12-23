const debugLogger = require("./debugLogger");

// Three launches, not three retries. A job that fails is terminal for the rest
// of the session -- re-enqueuing it immediately is how a permanently broken job
// becomes a busy loop -- and recoverInterrupted is the only thing that gives it
// another go. So the bound is on launches, which is what the issue asks for:
// "a job that always fails must not become an infinite loop across launches".
const MAX_ATTEMPTS = 3;

const PENDING = "pending";
const RUNNING = "running";
const FAILED = "failed";

/**
 * Persistence for the background job queue.
 *
 * Deliberately knows nothing about what a job DOES -- that is jobDispatch's
 * job -- so the SQL can be tested against a real database without Electron,
 * a pipeline manager, or a model.
 */
class JobStore {
  constructor(db) {
    this.db = db;
  }

  /**
   * Records a job.
   *
   * Returns the row to run, or null when this key is ALREADY QUEUED — which is
   * what makes enqueuing "post-call-12" twice run the pipeline for note 12 once.
   *
   * A `failed` row is not "already queued": it is a finished attempt that did
   * not work. Blocking a fresh request behind one would mean a single failure
   * silently swallowed every later request for that note, which is a worse
   * version of the bug this whole change exists to fix. So a failed row is
   * revived with the new payload instead. `attempts` deliberately survives, so
   * MAX_ATTEMPTS still bounds it.
   */
  insert(jobKey, kind, payload = {}) {
    const existing = this.db.prepare("SELECT * FROM jobs WHERE job_key = ?").get(jobKey);

    if (existing && existing.status !== FAILED) {
      return null;
    }

    if (existing) {
      this.db
        .prepare(
          `UPDATE jobs
           SET status = '${PENDING}', kind = ?, payload = ?, last_error = NULL,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(kind, JSON.stringify(payload), existing.id);
      return this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(existing.id);
    }

    this.db
      .prepare(
        `INSERT INTO jobs (job_key, kind, payload, status, attempts)
         VALUES (?, ?, ?, '${PENDING}', 0)`
      )
      .run(jobKey, kind, JSON.stringify(payload));

    return this.db.prepare("SELECT * FROM jobs WHERE job_key = ?").get(jobKey);
  }

  get(id) {
    return this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  }

  widenPendingPayload(jobKey, extraPayload) {
    const existing = this.db
      .prepare(`SELECT * FROM jobs WHERE job_key = ? AND status = '${PENDING}'`)
      .get(jobKey);
    if (!existing) return false;

    let payload = {};
    try {
      payload = JSON.parse(existing.payload) || {};
    } catch {
      payload = {};
    }

    this.db.prepare("UPDATE jobs SET payload = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(
      JSON.stringify({
        ...payload,
        ...(typeof extraPayload === "function" ? extraPayload(payload) : extraPayload),
      }),
      existing.id
    );
    return true;
  }

  markRunning(id) {
    this.db
      .prepare(
        `UPDATE jobs
         SET status = '${RUNNING}', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(id);
  }

  // A finished job leaves no row. The table is a work list, not a history --
  // keeping completed rows would need its own pruning, and nothing reads them.
  markDone(id) {
    this.db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
  }

  markFailed(id, error) {
    this.db
      .prepare(
        `UPDATE jobs
         SET status = '${FAILED}', last_error = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(String(error?.message || error || "unknown"), id);
  }

  hasActivePostCallJob(noteId) {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM jobs
           WHERE kind = 'post-call-pipeline'
             AND status IN ('${PENDING}', '${RUNNING}')
             AND json_extract(payload, '$.noteId') = ?
           LIMIT 1`
        )
        .get(noteId) !== undefined
    );
  }

  activeJobNoteIds(noteIds) {
    if (!noteIds || noteIds.length === 0) return new Set();
    const placeholders = noteIds.map(() => "?").join(", ");
    return new Set(
      this.db
        .prepare(
          `SELECT DISTINCT json_extract(payload, '$.noteId') AS noteId FROM jobs
           WHERE status IN ('${PENDING}', '${RUNNING}')
             AND json_valid(payload)
             AND json_extract(payload, '$.noteId') IN (${placeholders})`
        )
        .all(...noteIds)
        .map((row) => row.noteId)
    );
  }

  deleteJobsForNotes(noteIds) {
    if (!noteIds || noteIds.length === 0) return 0;
    const placeholders = noteIds.map(() => "?").join(", ");
    return this.db
      .prepare(
        `DELETE FROM jobs
         WHERE json_valid(payload) AND json_extract(payload, '$.noteId') IN (${placeholders})`
      )
      .run(...noteIds).changes;
  }

  pending() {
    return this.db.prepare(`SELECT * FROM jobs WHERE status = '${PENDING}' ORDER BY id ASC`).all();
  }

  /**
   * Puts back what a quit interrupted, and gives a failed job one more launch.
   *
   * `running` means the app died mid-job: it was interrupted, not rejected, so
   * it goes back to pending with its attempt already counted. A `failed` job
   * comes back only while it is under MAX_ATTEMPTS, which is what stops a job
   * that can never succeed from being retried forever.
   *
   * Returns the rows now pending, in insertion order. The caller re-enqueues
   * them into a queue that runs one at a time, so "not several at once" holds
   * by construction rather than by anything here.
   */
  recoverInterrupted() {
    // A row still marked `running` at startup did not reject -- it took the
    // process down with it, or the machine did. That is the ONE failure mode
    // this table exists for, and it is also the one that can loop: nothing runs
    // markFailed for a job that crashes, so without a bound here a job that
    // reliably kills the app is re-queued at every launch, forever, before any
    // window exists. That is strictly worse than the lost work it replaces.
    //
    // So the same MAX_ATTEMPTS bound applies. It cannot distinguish a crash from
    // an ordinary quit mid-job, and it does not need to: three launches is
    // enough for a real quit and few enough for a real crash.
    const interrupted = this.db
      .prepare(
        `UPDATE jobs SET status = '${PENDING}', updated_at = CURRENT_TIMESTAMP
         WHERE status = '${RUNNING}' AND attempts < ?`
      )
      .run(MAX_ATTEMPTS);

    // Anything still `running` has exhausted its attempts. Marked failed rather
    // than left `running` forever, so it reads as finished-and-broken instead of
    // in-flight, and so `insert` can revive it if the user asks again.
    const exhaustedInFlight = this.db
      .prepare(
        `UPDATE jobs
         SET status = '${FAILED}',
             last_error = COALESCE(last_error, 'interrupted repeatedly without completing'),
             updated_at = CURRENT_TIMESTAMP
         WHERE status = '${RUNNING}'`
      )
      .run();

    const retried = this.db
      .prepare(
        `UPDATE jobs SET status = '${PENDING}', updated_at = CURRENT_TIMESTAMP
         WHERE status = '${FAILED}' AND attempts < ?`
      )
      .run(MAX_ATTEMPTS);

    const exhausted = this.db
      .prepare(`SELECT COUNT(*) AS n FROM jobs WHERE status = '${FAILED}'`)
      .get().n;

    if (interrupted.changes || retried.changes || exhaustedInFlight.changes || exhausted) {
      debugLogger.info("Recovered background jobs", {
        interrupted: interrupted.changes,
        retried: retried.changes,
        exhaustedInFlight: exhaustedInFlight.changes,
        exhausted,
      });
    }

    return this.pending();
  }
}

module.exports = { JobStore, MAX_ATTEMPTS, PENDING, RUNNING, FAILED };
