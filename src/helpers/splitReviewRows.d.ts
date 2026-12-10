import type { DetectedCut } from "./callCuts";

export type SplitReviewRow = DetectedCut & { checked: boolean };

export function rowsFromCuts(
  cuts: readonly DetectedCut[],
  previous?: readonly SplitReviewRow[]
): SplitReviewRow[];

export function toggleRow<T extends { lineIndex: number; checked: boolean }>(
  rows: readonly T[],
  lineIndex: number
): T[];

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

export type ReviewRowState = "queued" | "checking" | "done" | "not-checked";

export type ReviewLine = { lineIndex: number; offsetSeconds: number; label: string; text: string };

export type ReviewCandidate = {
  position: number;
  lineIndex: number;
  text: string;
  atSeconds: number;
  atMs: number | null;
  gapSeconds: number;
  reasons: string[];
  score: number;
  detected: boolean;
  contentBacked: boolean;
  window: { before: ReviewLine[]; after: ReviewLine[] } | null;
};

export type ReviewRow = ReviewCandidate & {
  checked: boolean;
  touched: boolean;
  state: ReviewRowState;
  verdict: "yes" | "no" | "unsure" | null;
  quoteBefore: string | null;
  quoteAfter: string | null;
  suggestion: string | null;
  evidence: boolean;
  titleInput: string;
  manual?: boolean;
};

export type VerdictEvent = {
  state?: ReviewRowState;
  verdict?: "yes" | "no" | "unsure";
  quoteBefore?: string | null;
  quoteAfter?: string | null;
  title?: string | null;
  evidence?: boolean;
  modelMayTick?: boolean;
};

export type SplitSnapshot = {
  readonly cuts: readonly { lineIndex: number; expectedText: string; title: string }[];
  readonly rows: readonly ReviewRow[];
  readonly kept: readonly ReviewRow[];
  readonly firstTitle: string;
};

export type PartPreview = {
  count: number;
  startsAtMs: number | null;
  endsAtMs: number | null;
  startSeconds: number;
  endSeconds: number;
  firstText: string;
};

type TimedLine = { text?: string | null; timestamp?: number | null };

export function rowsFromCandidates(candidates: readonly ReviewCandidate[]): ReviewRow[];

export function applyVerdict(row: ReviewRow, event: VerdictEvent): ReviewRow;

export function setRowTitle(
  rows: readonly ReviewRow[],
  lineIndex: number,
  title: string
): ReviewRow[];

export function setRowWindow(
  rows: readonly ReviewRow[],
  lineIndex: number,
  window: ReviewCandidate["window"]
): ReviewRow[];

export function freeze(rows: readonly ReviewRow[], firstTitle: string): SplitSnapshot;

export function addManualRow(
  rows: readonly ReviewRow[],
  segments: readonly TimedLine[],
  lineIndex: number,
  clockMs: number | null
): { rows: ReviewRow[]; added: boolean };

export function partsPreview(
  segments: readonly TimedLine[],
  rows: readonly ReviewRow[],
  clockMs: number | null
): PartPreview[];

export function lineIdentityKey(transcript: string | null | undefined): string;
