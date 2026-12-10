import type { CallBoundaryReport } from "./callBoundaries";

export const MAX_CHOSEN_CUTS: 16;
export const MAX_SPLIT_TITLE_CHARS: 200;

export function capSplitTitle(value: unknown): string;

export type DetectedCut = {
  lineIndex: number;
  text: string;
  atSeconds: number;
  atMs: number | null;
  gapSeconds: number;
  reasons: string[];
  contentBacked: boolean;
};

export type CutIdentity = { lineIndex: number; timestamp: number; text: string; title: string };

export type ChosenCut = { lineIndex: number; expectedText?: string; title?: string };

type TimedSegment = { text?: string | null; timestamp?: number | null };

export function detectedCuts(
  segments: readonly TimedSegment[],
  clockMs?: number | null
): DetectedCut[];

export function chooseCuts(
  segments: readonly TimedSegment[],
  cuts: readonly ChosenCut[] | null | undefined
): { ok: true; identities: CutIdentity[] } | { ok: false; reason: string };

export function reportForChosenCuts(
  segments: readonly TimedSegment[],
  identities: readonly CutIdentity[],
  alreadySplit?: number
): CallBoundaryReport;
