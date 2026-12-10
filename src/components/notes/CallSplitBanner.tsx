import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Scissors } from "lucide-react";
import type { NoteItem } from "../../types/electron";
import { callSplitBannerState, type SplitEntryState } from "../../helpers/callSplitBannerState";
import type { DetectedCut } from "../../helpers/callCuts";
import { forgetFinishedPipeline } from "../../stores/postCallPipelineStore";

export default function CallSplitBanner({
  note,
  splitEntry,
  onVisibleChange,
  onOpenSplitReview,
}: {
  note: NoteItem;
  splitEntry: SplitEntryState;
  onVisibleChange?: (visible: boolean) => void;
  onOpenSplitReview: () => void;
}) {
  const { t } = useTranslation();
  const [callCount, setCallCount] = useState(1);
  const [cuts, setCuts] = useState<DetectedCut[]>([]);
  const [isDismissed, setIsDismissed] = useState(note.call_split_dismissed === 1);

  useEffect(() => {
    setIsDismissed(note.call_split_dismissed === 1);
  }, [note.id, note.call_split_dismissed]);

  useEffect(() => {
    setCallCount(1);
    setCuts([]);
  }, [note.id]);

  useEffect(() => {
    if (note.note_type !== "meeting" || !note.transcript) {
      setCallCount(1);
      setCuts([]);
      return;
    }

    let cancelled = false;
    void (async () => {
      const result = await window.electronAPI?.scanNoteCallBoundaries?.(note.id);
      if (cancelled || !result?.success) return;
      setCallCount(result.callCount ?? 1);
      setCuts(result.cuts ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [note.id, note.note_type, note.transcript]);

  const handleKeepAsOne = useCallback(() => {
    setIsDismissed(true);
    forgetFinishedPipeline(note.id);
    void window.electronAPI?.dismissNoteCallSplit?.(note.id);
  }, [note.id]);

  const state = callSplitBannerState({
    note: { ...note, call_split_dismissed: isDismissed ? 1 : note.call_split_dismissed },
    callCount,
    cuts,
    entry: splitEntry,
  });

  const isVisible = state.visible;
  useEffect(() => {
    onVisibleChange?.(isVisible);
    return () => onVisibleChange?.(false);
  }, [isVisible, onVisibleChange]);

  if (!state.visible) return null;

  const reasonText =
    state.disabledReason === "transcript-not-ready"
      ? t("notes.callSplit.waitForTranscript")
      : state.disabledReason === "unsafe"
        ? t("notes.splitAtLine.unsafe")
        : null;

  return (
    <div className="mx-5 mt-3 flex items-center gap-2 rounded-md border border-blue-500/30 bg-blue-500/8 px-3 py-2 text-[11px] leading-relaxed text-foreground/70">
      <Scissors size={12} className="shrink-0 text-blue-500/70" />
      <span className="flex-1">
        {state.waiting
          ? t("notes.callSplit.messageWaiting", { count: callCount })
          : t("notes.callSplit.message", { count: callCount })}
        {!state.waiting && note.enhanced_content && (
          <span className="block text-foreground/50">
            {t("notes.callSplit.wholeRecordingNotes")}
          </span>
        )}
        {reasonText && (
          <span id="call-split-unavailable" className="block text-foreground/50">
            {reasonText}
          </span>
        )}
        <span className="block text-foreground/50">{t("notes.callSplit.howTo")}</span>
      </span>
      <button
        className="shrink-0 h-6 px-2 rounded-md bg-foreground/5 hover:bg-foreground/10 text-foreground/70 disabled:opacity-40 disabled:pointer-events-none"
        data-action="banner-split"
        onClick={onOpenSplitReview}
        disabled={state.disabledReason !== null}
        aria-describedby={reasonText ? "call-split-unavailable" : undefined}
      >
        {t("notes.callSplit.splitCount", { count: callCount })}
      </button>
      <button
        className="shrink-0 h-6 px-2 rounded-md text-foreground/50 hover:text-foreground/70"
        onClick={handleKeepAsOne}
      >
        {t("notes.callSplit.keepAsOne")}
      </button>
    </div>
  );
}
