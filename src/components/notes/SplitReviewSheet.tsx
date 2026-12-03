import { useEffect, useMemo, useRef, useState } from "react";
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
import type { DetectedCut } from "../../helpers/callCuts";
import {
  chosenCuts,
  cutTimeLabel,
  partCountOf,
  rowsFromCuts,
  silenceParts,
  toggleRow,
  type SplitReviewRow,
} from "../../helpers/splitReviewRows";

interface SplitReviewSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cuts: DetectedCut[];
  disabledReason: "transcript-not-ready" | "unsafe" | null;
  isSplitting: boolean;
  onConfirm: (cuts: { lineIndex: number; expectedText: string }[]) => void;
}

export default function SplitReviewSheet({
  open,
  onOpenChange,
  cuts,
  disabledReason,
  isSplitting,
  onConfirm,
}: SplitReviewSheetProps) {
  const { t, i18n } = useTranslation();
  const [rows, setRows] = useState<SplitReviewRow[]>(() => rowsFromCuts(cuts));

  const wasOpenRef = useRef(false);

  useEffect(() => {
    const keepTicks = open && wasOpenRef.current;
    wasOpenRef.current = open;
    setRows((current) => rowsFromCuts(cuts, keepTicks ? current : []));
  }, [open, cuts]);

  const chosen = useMemo(() => chosenCuts(rows), [rows]);
  const partCount = partCountOf(rows);

  const timeOf = (row: SplitReviewRow) =>
    cutTimeLabel(row, (ms) =>
      new Date(ms).toLocaleString(i18n.language, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    );

  const silenceOf = (seconds: number) => {
    const parts = silenceParts(seconds);
    if (parts.unit === "daysHours") return t("notes.splitReview.silenceDaysHours", parts);
    if (parts.unit === "hoursMinutes") return t("notes.splitReview.silenceHoursMinutes", parts);
    return t("notes.splitReview.silenceMinutes", parts);
  };

  const disabledMessage =
    disabledReason === "transcript-not-ready"
      ? t("notes.callSplit.waitForTranscript")
      : disabledReason === "unsafe"
        ? t("notes.splitAtLine.unsafe")
        : chosen.length === 0
          ? t("notes.splitReview.noneChosen")
          : null;

  return (
    <Dialog open={open} onOpenChange={(next) => !isSplitting && onOpenChange(next)}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Scissors size={16} aria-hidden="true" />
            {t("notes.splitReview.title")}
          </DialogTitle>
          <DialogDescription>{t("notes.callSplit.confirmDescription")}</DialogDescription>
        </DialogHeader>

        <ul className="grid max-h-[50vh] gap-2 overflow-y-auto pr-1">
          {rows.map((row) => (
            <li key={row.lineIndex}>
              <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border/40 bg-foreground/3 px-3 py-2 text-xs">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                  checked={row.checked}
                  onChange={() => setRows((current) => toggleRow(current, row.lineIndex))}
                  disabled={isSplitting}
                  aria-label={t("notes.splitReview.cutLabel", { at: timeOf(row) })}
                />
                <span className="grid min-w-0 gap-0.5">
                  <span className="text-foreground/80 tabular-nums">
                    {t("notes.splitReview.afterSilence", {
                      at: timeOf(row),
                      silence: silenceOf(row.gapSeconds),
                    })}
                  </span>
                  <span className="line-clamp-2 text-muted-foreground">
                    {t("notes.splitReview.startsWith", { text: row.text })}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>

        {disabledMessage && (
          <p className="text-xs text-muted-foreground" role="status">
            {disabledMessage}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSplitting}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="destructive"
            onClick={() => onConfirm(chosen)}
            disabled={isSplitting || disabledReason !== null || chosen.length === 0}
          >
            {isSplitting
              ? t("notes.callSplit.splitting")
              : t("notes.callSplit.splitCount", { count: partCount })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
