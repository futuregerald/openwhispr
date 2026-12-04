export interface EnhancedBaseTracker {
  reset(noteId: number, next: string | null | undefined): void;
  stamp<F extends object>(noteId: number, fields: F): F;
  settle(
    noteId: number,
    sent: string | null | undefined,
    returned: { enhanced_content?: string | null; enhanced_digest?: string } | null | undefined
  ): void;
}
export function createEnhancedBaseTracker(): EnhancedBaseTracker;
