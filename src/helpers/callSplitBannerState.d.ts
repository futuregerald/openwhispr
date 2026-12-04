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
  pipelineRunning: boolean;
  safety: { ok: boolean; reason?: string };
}): CallSplitBannerState;
