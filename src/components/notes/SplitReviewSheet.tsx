import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Scissors } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Button } from "../ui/button";
import type { NoteItem, SplitReviewProgress, SplitReviewStartResult } from "../../types/electron";
import { MAX_CHOSEN_CUTS, MAX_SPLIT_TITLE_CHARS } from "../../helpers/callCuts";
import { lineSplitState } from "../../helpers/lineSplit";
import { timeOrder } from "../../helpers/lineCut";
import {
  addManualRow,
  applyVerdict,
  cutTimeLabel,
  elapsedLabel,
  freeze,
  lineIdentityKey,
  partsPreview,
  rowsFromCandidates,
  setRowTitle,
  setRowWindow,
  silenceParts,
  toggleRow,
  type ReviewLine,
  type ReviewRow,
  type SplitSnapshot,
} from "../../helpers/splitReviewRows";

export type SplitNoteCallsResult = {
  success: boolean;
  parentNoteId?: number;
  childNoteIds?: number[];
  reason?: string;
  error?: string;
};

type ReviewStatus = {
  modelAvailable: boolean | null;
  control: SplitReviewProgress["control"] | null;
  finished: SplitReviewProgress["finished"] | null;
};

interface SplitReviewSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  note: NoteItem;
  displaySegments: readonly { text?: string; timestamp?: number | null }[];
  splitBlockedReason: "transcript-not-ready" | "unsafe" | null;
  onSplitFinished: (result: SplitNoteCallsResult | undefined, error?: unknown) => void;
}

const REASON_KEYS: Record<string, string> = {
  "long-gap": "notes.splitReview.reasonGap",
  "very-long-gap": "notes.splitReview.reasonGap",
  "farewell-cue": "notes.splitReview.reasonFarewell",
  "opening-cue": "notes.splitReview.reasonOpening",
  "speaker-turnover": "notes.splitReview.reasonTurnover",
};

const PICKER_LIMIT = 200;
const SHORT_WINDOW = 3;

const parseStored = (transcript: string | null | undefined) => {
  try {
    const parsed = JSON.parse(transcript ?? "");
    return Array.isArray(parsed) ? (parsed as { text?: string; timestamp?: number | null }[]) : [];
  } catch {
    return [];
  }
};

const EMPTY_STATUS: ReviewStatus = { modelAvailable: null, control: null, finished: null };

const applyEvent = (rows: ReviewRow[], event: SplitReviewProgress) =>
  event.lineIndex === undefined
    ? rows
    : rows.map((row) => (row.lineIndex === event.lineIndex ? applyVerdict(row, event) : row));

const statusAfter = (status: ReviewStatus, event: SplitReviewProgress): ReviewStatus => {
  if (event.finished) {
    return { ...status, finished: event.finished, control: event.control ?? status.control };
  }
  const running = event.state === "checking" ? { ...status, finished: null } : status;
  if (event.control) return { ...running, control: event.control };
  return running;
};

const askedByRun = (row: ReviewRow) => !(row.manual && row.state === "not-checked");

export default function SplitReviewSheet({
  open,
  onOpenChange,
  note,
  displaySegments,
  splitBlockedReason,
  onSplitFinished,
}: SplitReviewSheetProps) {
  const { t, i18n } = useTranslation();
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [status, setStatus] = useState<ReviewStatus>(EMPTY_STATUS);
  const [loading, setLoading] = useState(false);
  const [transcriptChanged, setTranscriptChanged] = useState(false);
  const [snapshot, setSnapshot] = useState<SplitSnapshot | null>(null);
  const [isSplitting, setIsSplitting] = useState(false);
  const [firstTitle, setFirstTitle] = useState("");
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [picking, setPicking] = useState(false);
  const [filter, setFilter] = useState("");
  const [reviewLive, setReviewLive] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  const [clockMs, setClockMs] = useState<number | null>(null);
  const [titleRegenerates, setTitleRegenerates] = useState(false);

  const reviewIdRef = useRef<string | null>(null);
  const startTokenRef = useRef(0);
  const startingRef = useRef(false);
  const pendingRef = useRef<SplitReviewProgress[]>([]);
  const identityRef = useRef<string | null>(null);
  const noteIdRef = useRef(note.id);
  noteIdRef.current = note.id;
  const transcriptRef = useRef(note.transcript);
  transcriptRef.current = note.transcript;

  const cancelReview = useCallback(() => {
    startTokenRef.current += 1;
    startingRef.current = false;
    pendingRef.current = [];
    const reviewId = reviewIdRef.current;
    reviewIdRef.current = null;
    setReviewLive(false);
    setLoading(false);
    if (reviewId) void window.electronAPI?.splitReviewCancel?.(reviewId);
  }, []);

  const startReview = useCallback(async () => {
    cancelReview();
    const token = startTokenRef.current;
    startingRef.current = true;
    identityRef.current = lineIdentityKey(transcriptRef.current);
    setRows([]);
    setStatus(EMPTY_STATUS);
    setTranscriptChanged(false);
    setSnapshot(null);
    setExpanded(new Set());
    setPicking(false);
    setStartFailed(false);
    setLoading(true);

    let result: SplitReviewStartResult | undefined;
    try {
      result = await window.electronAPI?.splitReviewStart?.(noteIdRef.current);
    } catch {
      result = undefined;
    }
    if (token !== startTokenRef.current) {
      if (result?.reviewId) void window.electronAPI?.splitReviewCancel?.(result.reviewId);
      return;
    }
    startingRef.current = false;
    setLoading(false);
    if (!result?.success) {
      pendingRef.current = [];
      setStartFailed(true);
      return;
    }

    setClockMs(Number.isFinite(result.clockMs) ? (result.clockMs as number) : null);
    setTitleRegenerates(result.titleRegenerates === true);
    const reviewId = result.reviewId ?? null;
    reviewIdRef.current = reviewId;
    setReviewLive(reviewId !== null);
    const early = pendingRef.current.filter((event) => event.reviewId === reviewId);
    pendingRef.current = [];
    let next = rowsFromCandidates(result.candidates ?? []);
    let nextStatus: ReviewStatus = {
      modelAvailable: result.modelAvailable === true,
      control: null,
      finished: null,
    };
    for (const event of early) {
      next = applyEvent(next, event);
      nextStatus = statusAfter(nextStatus, event);
    }
    setRows(next);
    setStatus(nextStatus);
  }, [cancelReview]);

  useEffect(() => {
    if (!open) return undefined;
    const unsubscribe = window.electronAPI?.onSplitReviewProgress?.((event) => {
      if (startingRef.current && reviewIdRef.current === null) {
        pendingRef.current.push(event);
        return;
      }
      if (!reviewIdRef.current || event.reviewId !== reviewIdRef.current) return;
      setRows((current) => applyEvent(current, event));
      setStatus((current) => statusAfter(current, event));
    });
    void startReview();
    return () => {
      unsubscribe?.();
      cancelReview();
    };
  }, [open, note.id, startReview, cancelReview]);

  useEffect(() => {
    if (!open || identityRef.current === null) return;
    if (lineIdentityKey(note.transcript) === identityRef.current) return;
    cancelReview();
    setTranscriptChanged(true);
    setSnapshot(null);
  }, [open, note.transcript, cancelReview]);

  const segments = useMemo(() => parseStored(note.transcript), [note.transcript]);
  const tickedCount = rows.filter((row) => row.checked).length;
  const parts = useMemo(() => partsPreview(segments, rows, clockMs), [segments, rows, clockMs]);
  const pickerAvailable = useMemo(
    () => lineSplitState(note, displaySegments, { isRecording: false }).kind === "available",
    [note, displaySegments]
  );

  const pickerLines = useMemo(() => {
    if (!picking) return [];
    const taken = new Set(rows.map((row) => row.lineIndex));
    const needle = filter.trim().toLowerCase();
    return timeOrder(segments)
      .slice(1)
      .filter((entry) => !taken.has(entry.index))
      .filter((entry) => {
        const text = segments[entry.index]?.text ?? "";
        return needle === "" || text.toLowerCase().includes(needle);
      })
      .slice(0, PICKER_LIMIT)
      .map((entry) => ({ lineIndex: entry.index, text: segments[entry.index]?.text ?? "" }));
  }, [picking, rows, filter, segments]);

  const formatClock = (ms: number) =>
    new Date(ms).toLocaleString(i18n.language, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  const timeOf = (row: Pick<ReviewRow, "atSeconds" | "atMs">) => cutTimeLabel(row, formatClock);

  const silenceOf = (seconds: number) => {
    const silence = silenceParts(seconds);
    if (silence.unit === "daysHours") return t("notes.splitReview.silenceDaysHours", silence);
    if (silence.unit === "hoursMinutes") return t("notes.splitReview.silenceHoursMinutes", silence);
    return t("notes.splitReview.silenceMinutes", silence);
  };

  const blockedMessage =
    splitBlockedReason === "transcript-not-ready"
      ? t("notes.callSplit.waitForTranscript")
      : splitBlockedReason === "unsafe"
        ? t("notes.splitAtLine.unsafe")
        : transcriptChanged
          ? t("notes.splitReview.transcriptChanged")
          : tickedCount === 0
            ? t("notes.splitReview.noneChosen")
            : tickedCount > MAX_CHOSEN_CUTS
              ? t("notes.splitReview.tooMany", { max: MAX_CHOSEN_CUTS })
              : null;

  const checkSeam = async (lineIndex: number) => {
    const reviewId = reviewIdRef.current;
    if (!reviewId) return;
    const result = await window.electronAPI?.splitReviewCheck?.(reviewId, lineIndex);
    if (result?.success && result.window && reviewIdRef.current === reviewId) {
      const fresh = result.window;
      setRows((current) => setRowWindow(current, lineIndex, fresh));
    }
  };

  const stopReview = () => {
    const reviewId = reviewIdRef.current;
    if (reviewId) void window.electronAPI?.splitReviewStop?.(reviewId);
    setRows((current) =>
      current.map((row) =>
        row.state === "queued" || row.state === "checking"
          ? applyVerdict(row, { state: "not-checked" })
          : row
      )
    );
    setStatus((current) => ({ ...current, finished: "cancelled" }));
  };

  const resumeReview = async () => {
    const reviewId = reviewIdRef.current;
    if (!reviewId) return;
    const result = await window.electronAPI?.splitReviewResume?.(reviewId);
    if (result?.success && reviewIdRef.current === reviewId) {
      setStatus((current) => ({ ...current, finished: null }));
    }
  };

  const confirmSplit = async () => {
    if (!snapshot) return;
    cancelReview();
    setIsSplitting(true);
    try {
      const result = await window.electronAPI?.splitNoteCalls?.(
        note.id,
        snapshot.cuts.map((cut) => ({ ...cut })),
        { firstTitle: snapshot.firstTitle }
      );
      onSplitFinished(result);
      if (result?.success) onOpenChange(false);
    } catch (error) {
      onSplitFinished(undefined, error);
    } finally {
      setIsSplitting(false);
    }
  };

  const runRows = rows.filter(askedByRun);
  const checkedCount = runRows.filter(
    (row) => row.state === "done" || row.state === "not-checked"
  ).length;
  const running = status.modelAvailable === true && reviewLive && status.finished === null;
  const canResume =
    status.modelAvailable === true &&
    reviewLive &&
    status.finished === "cancelled" &&
    rows.some((row) => !row.manual && row.state === "not-checked");

  const availabilityLine =
    status.modelAvailable === false
      ? t("notes.splitReview.noModel")
      : status.finished === "model-unavailable"
        ? t("notes.splitReview.modelStopped")
        : status.finished === "busy"
          ? t("notes.splitReview.busy")
          : null;
  const controlLine =
    status.modelAvailable !== true
      ? null
      : status.control === "failed"
        ? t("notes.splitReview.controlFailed")
        : status.control === "not-run"
          ? t("notes.splitReview.controlNotRun")
          : status.control === "too-short"
            ? t("notes.splitReview.controlTooShort")
            : null;

  const verdictLabel = (row: ReviewRow) => {
    if (row.state === "checking") return t("notes.splitReview.verdictChecking");
    if (row.state === "not-checked") return t("notes.splitReview.verdictNotChecked");
    if (row.state === "queued") return t("notes.splitReview.verdictQueued");
    if (row.verdict === "yes") return t("notes.splitReview.verdictYes");
    if (row.verdict === "no") return t("notes.splitReview.verdictNo");
    return t("notes.splitReview.verdictUnsure");
  };

  const reasonsOf = (row: ReviewRow) => [
    ...new Set(row.reasons.map((reason) => REASON_KEYS[reason]).filter(Boolean)),
  ];

  const toggleExpanded = (lineIndex: number) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(lineIndex)) next.delete(lineIndex);
      else next.add(lineIndex);
      return next;
    });

  const lineOf = (line: ReviewLine) => (
    <li key={line.lineIndex} className="truncate">
      <span className="tabular-nums text-foreground/40">{elapsedLabel(line.offsetSeconds)}</span>{" "}
      <span className="text-foreground/60">{line.label}</span> {line.text}
    </li>
  );

  const renderLines = (row: ReviewRow) => {
    if (!row.window) {
      return (
        <span className="line-clamp-2 text-muted-foreground">
          {t("notes.splitReview.startsWith", { text: row.text })}
        </span>
      );
    }
    const wide = expanded.has(row.lineIndex);
    const before = wide ? row.window.before : row.window.before.slice(-SHORT_WINDOW);
    const after = wide ? row.window.after : row.window.after.slice(0, SHORT_WINDOW);
    return (
      <div className="grid gap-1">
        <ul className="grid gap-0.5 text-muted-foreground">{before.map(lineOf)}</ul>
        <div className="border-t border-dashed border-primary/40" aria-hidden="true" />
        <ul className="grid gap-0.5 text-muted-foreground">{after.map(lineOf)}</ul>
        <button
          type="button"
          className="justify-self-start text-[11px] text-foreground/50 hover:text-foreground/70"
          onClick={() => toggleExpanded(row.lineIndex)}
        >
          {wide ? t("notes.splitReview.collapse") : t("notes.splitReview.expand")}
        </button>
      </div>
    );
  };

  const renderRow = (row: ReviewRow) => (
    <li
      key={row.lineIndex}
      data-line-index={row.lineIndex}
      data-at-ms={row.atMs ?? ""}
      className="grid gap-2 rounded-md border border-border/40 bg-foreground/3 px-3 py-2 text-xs"
    >
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
          checked={row.checked}
          onChange={() => setRows((current) => toggleRow(current, row.lineIndex))}
          disabled={isSplitting}
          aria-label={t("notes.splitReview.cutLabel", { at: timeOf(row) })}
        />
        <div className="grid min-w-0 flex-1 gap-1">
          <span className="text-foreground/80 tabular-nums">
            {t("notes.splitReview.afterSilence", {
              at: timeOf(row),
              silence: silenceOf(row.gapSeconds),
            })}
          </span>
          {reasonsOf(row).length > 0 && (
            <span className="flex flex-wrap gap-1">
              {reasonsOf(row).map((key) => (
                <span
                  key={key}
                  className="rounded bg-foreground/5 px-1.5 py-0.5 text-foreground/60"
                >
                  {t(key)}
                </span>
              ))}
            </span>
          )}
          {renderLines(row)}
          {status.modelAvailable === true && (
            <span className="flex flex-wrap items-center gap-2">
              <span
                data-verdict={row.state === "done" ? (row.verdict ?? "unsure") : row.state}
                className="rounded bg-primary/10 px-1.5 py-0.5 text-foreground/70"
              >
                {verdictLabel(row)}
              </span>
              {reviewLive && row.state === "not-checked" && (
                <button
                  type="button"
                  className="text-[11px] text-primary hover:underline"
                  onClick={() => void checkSeam(row.lineIndex)}
                >
                  {row.manual && !row.window
                    ? t("notes.splitReview.checkWithAi")
                    : t("notes.splitReview.checkAgain")}
                </button>
              )}
            </span>
          )}
          {row.state === "done" && row.verdict === "yes" && row.quoteBefore && row.quoteAfter && (
            <span className="text-foreground/60">
              {t("notes.splitReview.quotesLabel", {
                before: row.quoteBefore,
                after: row.quoteAfter,
              })}
            </span>
          )}
          {row.checked && (
            <span className="flex items-center gap-2">
              <input
                type="text"
                value={row.titleInput}
                onChange={(event) =>
                  setRows((current) => setRowTitle(current, row.lineIndex, event.target.value))
                }
                maxLength={MAX_SPLIT_TITLE_CHARS}
                placeholder={row.suggestion ?? t("notes.splitReview.titlePlaceholder")}
                aria-label={t("notes.splitReview.titlePlaceholder")}
                className="h-7 min-w-0 flex-1 rounded-md border border-border/50 bg-transparent px-2 text-xs"
              />
              {row.suggestion && row.titleInput !== row.suggestion && (
                <button
                  type="button"
                  className="shrink-0 text-[11px] text-primary hover:underline"
                  onClick={() =>
                    setRows((current) => setRowTitle(current, row.lineIndex, row.suggestion ?? ""))
                  }
                >
                  {t("notes.splitReview.useSuggestion")}
                </button>
              )}
            </span>
          )}
        </div>
      </div>
    </li>
  );

  const reviewView = (
    <>
      <div className="grid gap-1 text-xs text-muted-foreground" role="status">
        <span>{t("notes.splitReview.heading", { count: rows.length })}</span>
        {running && (
          <span
            className="flex items-center gap-2"
            data-progress={`${checkedCount}/${runRows.length}`}
          >
            {t("notes.splitReview.progress", { done: checkedCount, total: runRows.length })}
            <button
              type="button"
              data-action="stop-review"
              className="text-[11px] text-primary hover:underline"
              onClick={stopReview}
            >
              {t("notes.splitReview.stop")}
            </button>
          </span>
        )}
        {canResume && (
          <button
            type="button"
            data-action="resume-review"
            className="justify-self-start text-[11px] text-primary hover:underline"
            onClick={() => void resumeReview()}
          >
            {t("notes.splitReview.resume")}
          </button>
        )}
        {availabilityLine && <span>{availabilityLine}</span>}
        {controlLine && <span>{controlLine}</span>}
        {loading && <span>{t("notes.splitReview.loading")}</span>}
        {!loading && !startFailed && rows.length === 0 && (
          <span>{t("notes.splitReview.noCandidates")}</span>
        )}
      </div>

      {startFailed && (
        <div className="flex items-center gap-2 text-xs text-destructive">
          <span>{t("notes.splitReview.startFailed")}</span>
          <button
            type="button"
            data-action="review-again"
            className="text-primary hover:underline"
            onClick={() => void startReview()}
          >
            {t("notes.splitReview.reviewAgain")}
          </button>
        </div>
      )}

      {transcriptChanged && (
        <div className="flex items-center gap-2 text-xs text-amber-600">
          <span>{t("notes.splitReview.transcriptChanged")}</span>
          <button
            type="button"
            data-action="review-again"
            className="text-primary hover:underline"
            onClick={() => void startReview()}
          >
            {t("notes.splitReview.reviewAgain")}
          </button>
        </div>
      )}

      <label className="grid gap-1 text-xs">
        <span className="text-foreground/70">{t("notes.splitReview.firstTitle")}</span>
        <input
          type="text"
          value={firstTitle}
          onChange={(event) => setFirstTitle(event.target.value)}
          maxLength={MAX_SPLIT_TITLE_CHARS}
          placeholder={note.title || t("notes.splitReview.titlePlaceholder")}
          className="h-7 rounded-md border border-border/50 bg-transparent px-2 text-xs"
        />
      </label>

      <ul className="grid max-h-[45vh] gap-2 overflow-y-auto pr-1">{rows.map(renderRow)}</ul>

      {pickerAvailable && !transcriptChanged && (
        <div className="grid gap-1 text-xs">
          <button
            type="button"
            data-action="add-cut"
            className="justify-self-start text-primary hover:underline"
            onClick={() => setPicking((current) => !current)}
          >
            {t("notes.splitReview.addCut")}
          </button>
          {picking && (
            <div className="grid gap-1">
              <input
                type="text"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={t("notes.splitReview.addCutFilter")}
                aria-label={t("notes.splitReview.addCutFilter")}
                className="h-7 rounded-md border border-border/50 bg-transparent px-2 text-xs"
              />
              <ul className="grid max-h-40 gap-0.5 overflow-y-auto">
                {pickerLines.length === 0 && (
                  <li className="text-muted-foreground">{t("notes.splitReview.addCutEmpty")}</li>
                )}
                {pickerLines.map((line) => (
                  <li key={line.lineIndex}>
                    <button
                      type="button"
                      data-pick-line={line.lineIndex}
                      className="w-full truncate rounded px-1 py-0.5 text-left hover:bg-foreground/5"
                      onClick={() => {
                        const added = addManualRow(rows, segments, line.lineIndex, clockMs);
                        if (added.added) setRows(added.rows);
                        setPicking(false);
                        setFilter("");
                      }}
                    >
                      {line.text}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {parts.length > 1 && (
        <div className="grid gap-0.5 text-xs text-muted-foreground">
          <span className="text-foreground/70">{t("notes.splitReview.partsHeading")}</span>
          {parts.map((part, index) => (
            <span key={`${part.startSeconds}-${index}`} className="truncate">
              {t("notes.splitReview.partLine", {
                index: index + 1,
                at: elapsedLabel(part.startSeconds),
                length: elapsedLabel(part.endSeconds - part.startSeconds),
                text: part.firstText,
              })}
            </span>
          ))}
        </div>
      )}

      {blockedMessage && (
        <p className="text-xs text-muted-foreground" role="status">
          {blockedMessage}
        </p>
      )}

      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSplitting}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="destructive"
          data-action="review-split"
          onClick={() => setSnapshot(freeze(rows, firstTitle))}
          disabled={isSplitting || blockedMessage !== null}
        >
          {t("notes.splitReview.split", { count: tickedCount + 1 })}
        </Button>
      </DialogFooter>
    </>
  );

  const confirmView = snapshot && (
    <>
      <p className="text-xs text-foreground/80">
        {t("notes.splitReview.confirmHeading", { count: snapshot.cuts.length + 1 })}
      </p>
      <p className="text-xs text-muted-foreground">
        {!snapshot.firstTitle && titleRegenerates
          ? t("notes.splitReview.confirmFirstRegenerated")
          : t("notes.splitReview.confirmFirst", {
              title: snapshot.firstTitle || note.title || t("notes.splitReview.confirmUntitled"),
            })}
      </p>
      <ul className="grid max-h-[45vh] gap-1 overflow-y-auto text-xs">
        {snapshot.rows.map((row) => (
          <li key={row.lineIndex} data-confirm-line={row.lineIndex} className="truncate">
            {t("notes.splitReview.confirmList", {
              at: timeOf(row),
              text: row.text,
              title: row.titleInput.trim() || t("notes.splitReview.confirmUntitled"),
            })}
          </li>
        ))}
      </ul>
      {snapshot.kept.length > 0 && (
        <ul className="grid gap-1 text-xs text-muted-foreground">
          {snapshot.kept.map((row) => (
            <li key={row.lineIndex} data-kept-line={row.lineIndex}>
              {t("notes.splitReview.confirmKept", { at: timeOf(row) })}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">{t("notes.splitReview.confirmIrreversible")}</p>
      <DialogFooter>
        <Button variant="outline" onClick={() => setSnapshot(null)} disabled={isSplitting}>
          {t("notes.splitReview.back")}
        </Button>
        <Button
          variant="destructive"
          data-action="confirm-split"
          onClick={() => void confirmSplit()}
          disabled={isSplitting || transcriptChanged || splitBlockedReason !== null}
        >
          {isSplitting ? t("notes.callSplit.splitting") : t("notes.splitReview.confirmSplit")}
        </Button>
      </DialogFooter>
    </>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => !isSplitting && onOpenChange(next)}>
      <DialogContent className="sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Scissors size={16} aria-hidden="true" />
            {t("notes.splitReview.title")}
          </DialogTitle>
          <DialogDescription>{t("notes.splitReview.description")}</DialogDescription>
        </DialogHeader>
        {snapshot ? confirmView : reviewView}
      </DialogContent>
    </Dialog>
  );
}
