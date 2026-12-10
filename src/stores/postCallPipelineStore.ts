import { create } from "zustand";

export type PipelineStep =
  "retranscribe" | "splitCalls" | "title" | "classify" | "notes" | "pipeline";
export type PipelineStepStatus = "pending" | "running" | "complete" | "skipped" | "error";
export type RetranscribeSubStage = "converting" | "transcribing" | "diarizing";
export type DebriefSubStage = "analyzing" | "writing";
export type PipelineSubStage = RetranscribeSubStage | DebriefSubStage;

export interface TranscriptDiff {
  totalSegments: number;
  changedSegments: number;
  newSpeakerSplits: number;
}

export interface PipelineNoteState {
  noteId: number;
  currentStep: PipelineStep;
  currentStatus: PipelineStepStatus;
  subStage: PipelineSubStage | null;
  error: string | null;
  startedAt: number;
  steps: Partial<Record<PipelineStep, PipelineStepStatus>>;
  diff: TranscriptDiff | null;
  preservedReason: string | null;
  awaitingSplit: boolean;
}

interface PostCallPipelineStoreState {
  activePipelines: Record<number, PipelineNoteState>;
}

export const usePostCallPipelineStore = create<PostCallPipelineStoreState>()(() => ({
  activePipelines: {},
}));

export function handlePipelineStatus(payload: {
  noteId: number;
  step: PipelineStep;
  status: PipelineStepStatus;
  subStage?: PipelineSubStage;
  error?: string;
  diff?: TranscriptDiff;
  preserved?: boolean;
  reason?: string;
}) {
  const { noteId, step, status, subStage, error, diff, preserved, reason } = payload;
  const { activePipelines } = usePostCallPipelineStore.getState();

  if (step === "pipeline" && status === "running") {
    usePostCallPipelineStore.setState({
      activePipelines: {
        ...activePipelines,
        [noteId]: {
          noteId,
          currentStep: step,
          currentStatus: status,
          subStage: null,
          error: null,
          startedAt: Date.now(),
          steps: { pipeline: status },
          diff: null,
          preservedReason: null,
          awaitingSplit: false,
        },
      },
    });
    return;
  }

  if (step === "pipeline" && status === "complete") {
    // A preserved re-transcription is the one outcome the user still needs to see after
    // the run ends: the note kept its old transcript instead of being upgraded.
    const finished = activePipelines[noteId];
    const next = { ...activePipelines };
    if (finished?.preservedReason || finished?.awaitingSplit) {
      next[noteId] = { ...finished, currentStep: step, currentStatus: status };
    } else {
      delete next[noteId];
    }
    usePostCallPipelineStore.setState({ activePipelines: next });
    return;
  }

  const existing = activePipelines[noteId] ?? {
    noteId,
    currentStep: step,
    currentStatus: status,
    subStage: null,
    error: null,
    startedAt: Date.now(),
    steps: {},
    diff: null,
    preservedReason: null,
    awaitingSplit: false,
  };

  const updated: PipelineNoteState = {
    ...existing,
    currentStep: step,
    currentStatus: status,
    subStage: subStage ?? null,
    error: error ?? null,
    steps: { ...existing.steps, [step]: status },
    diff: diff ?? existing.diff,
    preservedReason: preserved ? (reason ?? "unknown") : existing.preservedReason,
    awaitingSplit:
      step === "notes"
        ? status === "skipped" && reason === "awaiting-split"
        : existing.awaitingSplit,
  };

  usePostCallPipelineStore.setState({
    activePipelines: { ...activePipelines, [noteId]: updated },
  });
}

export function isFinishedPipeline(p: PipelineNoteState): boolean {
  return p.currentStep === "pipeline" && p.currentStatus === "complete";
}

function isInFlight(p: PipelineNoteState): boolean {
  return !isFinishedPipeline(p) && p.currentStatus !== "error" && !p.awaitingSplit;
}

export function forgetPipeline(noteId: number) {
  const { activePipelines } = usePostCallPipelineStore.getState();
  if (!(noteId in activePipelines)) return;
  const next = { ...activePipelines };
  delete next[noteId];
  usePostCallPipelineStore.setState({ activePipelines: next });
}

export function forgetFinishedPipeline(noteId: number) {
  const entry = usePostCallPipelineStore.getState().activePipelines[noteId];
  if (entry && isFinishedPipeline(entry)) forgetPipeline(noteId);
}

export function selectActivePipelineCount(state: PostCallPipelineStoreState): number {
  return Object.values(state.activePipelines).filter(isInFlight).length;
}

export function selectPipelineForNote(
  state: PostCallPipelineStoreState,
  noteId: number | null
): PipelineNoteState | null {
  if (noteId == null) return null;
  return state.activePipelines[noteId] ?? null;
}

export function selectAnyActivePipeline(
  state: PostCallPipelineStoreState
): PipelineNoteState | null {
  const entries = Object.values(state.activePipelines);
  return (
    entries.find((p) => p.currentStatus === "running" && isInFlight(p)) ??
    entries.find(isInFlight) ??
    entries.find((p) => p.currentStatus === "error") ??
    null
  );
}
