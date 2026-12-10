export const CONFIRMATION_TIMEOUT_MS = 120000;

const abortError = () => {
  const error = new Error("Confirmation cancelled");
  error.name = "AbortError";
  return error;
};

const INVISIBLE_CONTROLS =
  /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u2060-\u2064\u061c\ufeff\u00ad\u180e\u{e0000}-\u{e007f}]/gu;

export const displayQuery = (query) =>
  typeof query === "string" ? query.replace(INVISIBLE_CONTROLS, "") : "";

export const settleStoppedSearches = (toolCalls, { declined, stopped, awaitingIds = [] }) => {
  const awaiting = [...awaitingIds];
  return toolCalls?.map((call) => {
    if (call.name !== "web_search" || call.status !== "executing") return call;
    const at = awaiting.indexOf(call.id);
    if (at !== -1) awaiting.splice(at, 1);
    return { ...call, status: "completed", result: at !== -1 ? declined : stopped };
  });
};

export const isAwaitingDecision = (status, toolCallId, pendingIds) =>
  status === "executing" && pendingIds.includes(toolCallId);

export function createToolConfirmations({
  timeoutMs = CONFIRMATION_TIMEOUT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const pending = new Map();
  const listeners = new Set();
  let snapshot = [];
  let counter = 0;

  const publish = () => {
    snapshot = Array.from(pending.values(), (entry) => entry.toolCallId);
    for (const listener of listeners) listener();
  };

  const settle = (key, settleWith) => {
    const entry = pending.get(key);
    if (!entry) return false;
    pending.delete(key);
    clearTimer(entry.timer);
    entry.abortSignal?.removeEventListener("abort", entry.onAbort);
    publish();
    settleWith(entry);
    return true;
  };

  return {
    request(toolCallId, abortSignal) {
      if (abortSignal?.aborted) return Promise.reject(abortError());
      return new Promise((resolve, reject) => {
        const key = `${toolCallId}#${(counter += 1)}`;
        const onAbort = () => settle(key, (entry) => entry.reject(abortError()));
        const timer = setTimer(() => settle(key, (entry) => entry.resolve(false)), timeoutMs);
        abortSignal?.addEventListener("abort", onAbort, { once: true });
        pending.set(key, { toolCallId, resolve, reject, timer, abortSignal, onAbort });
        publish();
      });
    },
    decide(toolCallId, allow, position = 0) {
      const keys = [];
      for (const [key, entry] of pending) if (entry.toolCallId === toolCallId) keys.push(key);
      const key = keys[position];
      return key === undefined ? false : settle(key, (entry) => entry.resolve(allow === true));
    },
    getPendingIds() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const toolConfirmations = createToolConfirmations();
