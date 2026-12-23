// @ts-check

/** @typedef {{ ids: number[], anchorId: number | null }} NoteSelection */

/** @type {NoteSelection} */
export const emptySelection = { ids: [], anchorId: null };

/**
 * @param {{ shiftKey?: boolean, metaKey?: boolean, ctrlKey?: boolean }} event
 * @param {boolean} isMac
 * @returns {"range" | "toggle" | "open"}
 */
export function clickIntent(event, isMac) {
  if (event && event.shiftKey) return "range";
  if (event && (isMac ? event.metaKey : event.ctrlKey)) return "toggle";
  return "open";
}

/**
 * @param {NoteSelection} state
 * @param {{ type: "toggle" | "start", id: number }
 *   | { type: "range", id: number, orderedIds: number[] }
 *   | { type: "clear" }
 *   | { type: "prune", visibleIds: number[] }} action
 * @returns {NoteSelection}
 */
export function selectionReducer(state, action) {
  switch (action.type) {
    case "toggle": {
      const has = state.ids.includes(action.id);
      return {
        ids: has ? state.ids.filter((id) => id !== action.id) : [...state.ids, action.id],
        anchorId: action.id,
      };
    }
    case "start":
      return { ids: [action.id], anchorId: action.id };
    case "range": {
      const anchor = state.anchorId ?? action.id;
      const from = action.orderedIds.indexOf(anchor);
      const to = action.orderedIds.indexOf(action.id);
      if (from < 0 || to < 0) return selectionReducer(state, { type: "toggle", id: action.id });
      const span = action.orderedIds.slice(Math.min(from, to), Math.max(from, to) + 1);
      const ids = [...state.ids];
      for (const id of span) if (!ids.includes(id)) ids.push(id);
      return { ids, anchorId: anchor };
    }
    case "clear":
      return state.ids.length === 0 && state.anchorId === null ? state : emptySelection;
    case "prune": {
      const visible = new Set(action.visibleIds);
      const ids = state.ids.filter((id) => visible.has(id));
      if (ids.length === state.ids.length) return state;
      return {
        ids,
        anchorId: state.anchorId != null && visible.has(state.anchorId) ? state.anchorId : null,
      };
    }
    default:
      return state;
  }
}
