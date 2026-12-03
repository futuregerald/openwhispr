// @ts-check

const MAX_TRACKED_NOTES = 100;

export const createEnhancedBaseTracker = () => {
  /** @type {Map<number, string>} */
  const digests = new Map();

  return {
    /**
     * @param {number} noteId
     * @param {string | null | undefined} next
     */
    reset(noteId, next) {
      if (typeof next !== "string") return;
      digests.delete(noteId);
      digests.set(noteId, next);
      while (digests.size > MAX_TRACKED_NOTES) {
        digests.delete(digests.keys().next().value);
      }
    },
    /**
     * @param {number} noteId
     * @param {Record<string, unknown>} fields
     * @returns {Record<string, unknown>}
     */
    stamp(noteId, fields) {
      const digest = digests.get(noteId);
      if (fields.enhanced_content === undefined || digest === undefined) return fields;
      return { ...fields, enhanced_base_digest: digest };
    },
    /**
     * @param {number} noteId
     * @param {string | null | undefined} sent
     * @param {{ enhanced_content?: string | null, enhanced_digest?: string } | null | undefined} returned
     */
    settle(noteId, sent, returned) {
      if (sent === undefined || !returned) return;
      if (returned.enhanced_content === sent && typeof returned.enhanced_digest === "string") {
        this.reset(noteId, returned.enhanced_digest);
      }
    },
  };
};
