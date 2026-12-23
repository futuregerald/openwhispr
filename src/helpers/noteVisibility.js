// @ts-check

const VISIBLE_NOTE = "deleted_at IS NULL AND combined_into_note_id IS NULL";

/** @param {string} [alias] */
function visibleNoteSql(alias = "") {
  const prefix = alias ? `${alias}.` : "";
  return `${prefix}deleted_at IS NULL AND ${prefix}combined_into_note_id IS NULL`;
}

/** @param {any} row */
function isVisibleNote(row) {
  if (!row) return false;
  if (!("combined_into_note_id" in row)) {
    throw new Error("isVisibleNote needs a row that selects combined_into_note_id");
  }
  return !row.deleted_at && row.combined_into_note_id == null;
}

/** @param {any} row */
function combinedIntoOf(row) {
  return row && row.combined_into_note_id != null ? row.combined_into_note_id : null;
}

module.exports = { VISIBLE_NOTE, visibleNoteSql, isVisibleNote, combinedIntoOf };
