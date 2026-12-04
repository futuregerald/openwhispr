import type { DetectedCut } from "./callCuts";

export type SplitReviewRow = DetectedCut & { checked: boolean };

export function rowsFromCuts(
  cuts: readonly DetectedCut[],
  previous?: readonly SplitReviewRow[]
): SplitReviewRow[];

export function toggleRow(rows: readonly SplitReviewRow[], lineIndex: number): SplitReviewRow[];

export function chosenCuts(
  rows: readonly SplitReviewRow[]
): { lineIndex: number; expectedText: string }[];

export function partCountOf(rows: readonly SplitReviewRow[]): number;

export type SilenceParts =
  | { unit: "minutes"; minutes: number }
  | { unit: "hoursMinutes"; hours: number; minutes: number }
  | { unit: "daysHours"; days: number; hours: number };

export function silenceParts(seconds: number): SilenceParts;

export function elapsedLabel(seconds: number): string;

export function cutTimeLabel(
  row: Pick<DetectedCut, "atSeconds" | "atMs">,
  formatClock: (ms: number) => string
): string;
