// @ts-check

/**
 * @param {{
 *   write: (noteId: number, fields: Record<string, unknown>) => any,
 *   delayMs: number,
 *   timers?: { setTimeout: (fn: () => void, ms: number) => any, clearTimeout: (id: any) => void },
 *   onError?: (err: Error) => void,
 * }} options
 */
export const createNoteSaveQueue = ({
  write,
  delayMs,
  timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
  onError,
}) => {
  /** @type {{ noteId: number, fields: Record<string, unknown> } | null} */
  let pending = null;
  let timer = null;

  const clearTimer = () => {
    if (timer != null) timers.clearTimeout(timer);
    timer = null;
  };

  const reportError = (err) => {
    if (onError) onError(err);
  };

  /** @returns {Promise<void>} */
  const flush = () => {
    clearTimer();
    if (!pending) return Promise.resolve();
    const { noteId, fields } = pending;
    pending = null;
    try {
      const result = write(noteId, fields);
      if (result && typeof result.then === "function") {
        return result.then(() => undefined, reportError);
      }
    } catch (err) {
      reportError(err);
    }
    return Promise.resolve();
  };

  return {
    schedule(noteId, fields) {
      if (pending && pending.noteId !== noteId) flush();
      pending = {
        noteId,
        fields: pending ? { ...pending.fields, ...fields } : { ...fields },
      };
      clearTimer();
      timer = timers.setTimeout(flush, delayMs);
    },
    flush,
    cancel(noteId) {
      if (!pending || pending.noteId !== noteId) return;
      clearTimer();
      pending = null;
    },
    hasPending(noteId) {
      return pending != null && pending.noteId === noteId;
    },
  };
};
