export type CallSplitBannerState =
  | { visible: false }
  | {
      visible: true;
      waiting: boolean;
      disabledReason: "transcript-not-ready" | "unsafe" | null;
    };

export function callSplitBannerState(input: {
  note: { call_split_dismissed?: number | null; enhanced_content?: string | null } | null;
  callCount: number;
  cuts: readonly { contentBacked: boolean }[];
  entry: SplitEntryState;
}): CallSplitBannerState;

export type SplitEntryState =
  | { kind: "hidden" }
  | { kind: "enabled" }
  | { kind: "disabled"; reason: "transcript-not-ready" | "unsafe" };

export function splitEntryState(input: {
  note: {
    note_type?: string | null;
    transcript?: string | null;
    transcript_origin_ms?: number | null;
    updated_at?: string | null;
  } | null;
  isRecording: boolean;
  pipeline: { currentStep: string; currentStatus: string } | null | undefined;
}): SplitEntryState;
