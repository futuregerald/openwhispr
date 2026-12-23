import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  Download,
  Loader2,
  FileText,
  Sparkles,
  AlignLeft,
  MessageSquareText,
  Calendar,
  LinkIcon,
  FolderOpen,
  Search,
  Plus,
  Check,
  Share2,
  RotateCcw,
  RefreshCw,
  Scissors,
} from "lucide-react";
import { useToast } from "../ui/useToast";
import {
  usePostCallPipelineStore,
  selectPipelineForNote,
} from "../../stores/postCallPipelineStore";
import { RichTextEditor } from "../ui/RichTextEditor";
import type { Editor } from "@tiptap/react";
import { MeetingTranscriptChat, SelectionBar } from "./MeetingTranscriptChat";
import type { TranscriptSegment } from "../../stores/meetingRecordingStore";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "../ui/dropdown-menu";
import { cn } from "../lib/utils";
import type { NoteItem, FolderItem } from "../../types/electron";
import type { ActionProcessingState } from "../../hooks/useActionProcessing";
import ActionProcessingOverlay from "./ActionProcessingOverlay";
import NoteBottomBar from "./NoteBottomBar";
import RecorderDeck from "./RecorderDeck";
import { overlayStillMatches } from "../../helpers/transcriptOverlay";
import { lineSplitState, splitFailureKey } from "../../helpers/lineSplit";
import { splitEntryState } from "../../helpers/callSplitBannerState";
import CombinedNoteChip from "./CombinedNoteChip";
import { useCombinedSources } from "../../hooks/useCombinedSources";
import SplitAtLineDialog from "./SplitAtLineDialog";
import SplitReviewSheet, { type SplitNoteCallsResult } from "./SplitReviewSheet";
import EmbeddedChat, { type EmbeddedChatMode } from "./EmbeddedChat";
import { useEmbeddedChat } from "../../hooks/useEmbeddedChat";
import { normalizeDbDate } from "../../utils/dateFormatting";
import { classifyDiarizationPayload } from "../../utils/diarizationPayloadGuard";
import logger from "../../utils/logger";
import { parseTranscriptSegments } from "../../utils/parseTranscriptSegments";
import {
  applyTranscriptSpeakerPatch,
  lockTranscriptSpeaker,
  serializeTranscriptSegments,
} from "../../helpers/transcriptSpeakerState";
import { externalRenameUpdate } from "../../helpers/speakerMappingBroadcast";
import { foldSpeakersInto } from "../../helpers/speakerFold";
import {
  defaultNoteViewMode,
  hasGeneratedNotes,
  shouldOpenArrivedNotes,
} from "../../helpers/meetingViewMode";
import NoteParticipants from "./NoteParticipants";
import CallSplitBanner from "./CallSplitBanner";
import MeetingTypePicker from "./MeetingTypePicker";
import MeetingTypeEditor from "./MeetingTypeEditor";
import type { CalendarAttendee } from "../../types/calendar";

function formatNoteDate(dateStr: string): string {
  const date = normalizeDbDate(dateStr);
  if (Number.isNaN(date.getTime())) return "";
  const datePart = date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const timePart = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${datePart} \u00b7 ${timePart}`;
}

function formatShortDate(dateStr: string): string {
  const date = normalizeDbDate(dateStr);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export interface Enhancement {
  content: string;
  isStale: boolean;
  onChange: (noteId: number, content: string) => void;
}

type MeetingViewMode = "raw" | "transcript" | "enhanced";

interface NoteEditorProps {
  note: NoteItem;
  onTitleChange: (noteId: number, title: string) => void;
  onContentChange: (noteId: number, content: string) => void;
  isSaving: boolean;
  isRecording: boolean;
  isProcessing: boolean;
  onStartRecording: () => void;
  onStopRecording: () => void;
  onExportNote?: (format: "md" | "txt") => void;
  onExportTranscript?: (format: "txt" | "srt" | "json" | "md") => void;
  enhancement?: Enhancement;
  actionPicker?: React.ReactNode;
  actionProcessingState?: ActionProcessingState;
  actionCurrentPass?: number | null;
  actionTotalPasses?: number | null;
  actionName?: string | null;
  diarizationSessionId?: string | null;
  meetingTranscript?: string;
  meetingSegments?: TranscriptSegment[];
  meetingMicPartial?: string;
  meetingSystemPartial?: string;
  onLiveSpeakerLock?: (speakerId: string, displayName: string) => void;
  liveTranscript?: string;
  sessionDiarizationEnabled?: boolean;
  sessionExpectedCount?: number;
  userTouchedStepper?: boolean;
  onSetSessionDiarizationEnabled?: (enabled: boolean) => void;
  onSetSessionExpectedCount?: (count: number) => void;
  folderName?: string | null;
  calendarEventName?: string | null;
  folders?: FolderItem[];
  onMoveToFolder?: (noteId: number, folderId: number) => void;
  onCreateFolderAndMove?: (noteId: number, folderName: string) => void;
  splitRequest?: { noteId: number; nonce: number } | null;
  onSplitRequestHandled?: () => void;
  onSeparateCombined?: (noteId: number) => void;
}

export default function NoteEditor({
  note,
  onTitleChange,
  onContentChange,
  isSaving,
  isRecording,
  isProcessing,
  onStartRecording,
  onStopRecording,
  onExportNote,
  onExportTranscript,
  enhancement,
  actionPicker,
  actionProcessingState,
  actionCurrentPass,
  actionTotalPasses,
  actionName,
  diarizationSessionId,
  meetingTranscript,
  meetingSegments,
  meetingMicPartial,
  meetingSystemPartial,
  onLiveSpeakerLock,
  liveTranscript,
  sessionDiarizationEnabled,
  sessionExpectedCount,
  userTouchedStepper,
  onSetSessionDiarizationEnabled,
  onSetSessionExpectedCount,
  folderName,
  calendarEventName,
  folders,
  onMoveToFolder,
  onCreateFolderAndMove,
  splitRequest,
  onSplitRequestHandled,
  onSeparateCombined,
}: NoteEditorProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [viewMode, setViewMode] = useState<MeetingViewMode>(() =>
    defaultNoteViewMode(note.note_type, note.enhanced_content)
  );
  const userChoseViewRef = useRef(false);
  const markViewChosen = useCallback(() => {
    userChoseViewRef.current = true;
  }, []);
  const chooseView = useCallback(
    (mode: MeetingViewMode) => {
      markViewChosen();
      setViewMode(mode);
    },
    [markViewChosen]
  );
  const [chatMode, setChatMode] = useState<EmbeddedChatMode>("hidden");
  const [holdsSeveralCalls, setHoldsSeveralCalls] = useState(false);
  const [folderSearch, setFolderSearch] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [isDiarizing, setIsDiarizing] = useState(false);
  const [showTypeEditor, setShowTypeEditor] = useState(false);
  const [meetingTypeKey, setMeetingTypeKey] = useState(0);

  // Full re-process: re-run the whole post-call pipeline (retranscribe → title →
  // classify → notes) with current settings/models. Runs in the background job
  // queue; the pipeline indicator shows progress. Overwrites the generated
  // notes, so a two-click inline confirm guards notes that already have AI
  // content. Superset of the transcription-only retranscribe above.
  const [pendingReprocess, setPendingReprocess] = useState(false);
  const notePipeline = usePostCallPipelineStore((s) => selectPipelineForNote(s, note.id));
  const isReprocessing = notePipeline?.currentStatus === "running";
  const isPipelineBusy =
    notePipeline != null &&
    notePipeline.currentStep !== "pipeline" &&
    notePipeline.currentStatus !== "error";

  // Re-transcription declines rather than replacing a transcript it cannot fully
  // reproduce. The reason is persisted on the note, so the notice survives a pipeline
  // that ran while this window was closed.
  const preservedTranscriptKey = useMemo(() => {
    const reason = notePipeline?.preservedReason ?? note.retranscribe_outcome ?? null;
    if (!reason) return null;
    if (reason === "incomplete-source-coverage") return "incompleteSourceCoverage";
    if (reason === "no-segments") return "noSegments";
    return "unknown";
  }, [notePipeline?.preservedReason, note.retranscribe_outcome]);

  const isSliceOfSharedRecording = note.slice_start_s != null;

  const startReprocess = useCallback(async () => {
    setPendingReprocess(false);
    const large = await window.electronAPI?.checkWhisperModelDownloaded?.("large");
    if (!large?.downloaded) {
      toast({ title: t("notes.reprocess.downloadNeeded"), variant: "default" });
      await window.electronAPI?.downloadWhisperModel?.("large");
      return;
    }
    const result = await window.electronAPI?.retryPipelineStep?.(note.id, "retranscribe", {
      allowOverwrite: true,
    });
    if (result && result.success === false) {
      toast({
        title: t("notes.reprocess.failed", { error: result.error }),
        variant: "destructive",
      });
    } else {
      toast({ title: t("notes.reprocess.started") });
    }
  }, [note.id, t, toast]);

  const [pendingRegenerateNotes, setPendingRegenerateNotes] = useState(false);

  const startRegenerateNotes = useCallback(async () => {
    setPendingRegenerateNotes(false);
    const result = await window.electronAPI?.regenerateNotes?.(note.id);
    toast({
      title:
        result?.queued === false
          ? t("notes.regenerateNotes.alreadyRunning")
          : t("notes.regenerateNotes.started"),
    });
  }, [note.id, t, toast]);

  const handleRegenerateNotesClick = useCallback(() => {
    if (note.enhanced_content && !pendingRegenerateNotes) {
      setPendingRegenerateNotes(true);
      return;
    }
    void startRegenerateNotes();
  }, [note.enhanced_content, pendingRegenerateNotes, startRegenerateNotes]);

  const handleReprocessClick = useCallback(() => {
    if (note.enhanced_content && !pendingReprocess) {
      setPendingReprocess(true);
      return;
    }
    void startReprocess();
  }, [note.enhanced_content, pendingReprocess, startReprocess]);
  const [diarizedSegments, setDiarizedSegments] = useState<TranscriptSegment[] | null>(null);
  const [speakerMappings, setSpeakerMappings] = useState<Record<string, string>>({});
  const [speakerProfiles, setSpeakerProfiles] = useState<
    Array<{ id: number; display_name: string; email: string | null }>
  >([]);
  const editorRef = useRef<Editor | null>(null);

  const embeddedChat = useEmbeddedChat({
    noteId: note.id,
    folderId: note.folder_id,
    noteTitle: note.title,
    noteContent: note.content,
    noteTranscript: note.transcript ?? undefined,
  });
  const titleRef = useRef<HTMLDivElement>(null);
  const prevNoteIdRef = useRef<number>(note.id);
  const autoShowDoneRef = useRef(false);

  const segmentContainerRef = useRef<HTMLDivElement>(null);
  const [indicatorStyle, setIndicatorStyle] = useState<React.CSSProperties>({ opacity: 0 });
  const scheduleUiUpdate = useCallback((callback: () => void) => {
    const frameId = window.requestAnimationFrame(callback);
    return () => window.cancelAnimationFrame(frameId);
  }, []);

  const effectiveTranscript = liveTranscript || meetingTranscript || note.transcript || "";
  const hasMeetingTranscript = !isRecording && !!effectiveTranscript;

  const filteredFolders = useMemo(
    () =>
      folderSearch && folders
        ? folders.filter((f) => f.name.toLowerCase().includes(folderSearch.toLowerCase()))
        : (folders ?? []),
    [folders, folderSearch]
  );

  const overlaySegments = useMemo(
    () =>
      diarizedSegments && overlayStillMatches(note.transcript, diarizedSegments)
        ? diarizedSegments
        : null,
    [diarizedSegments, note.transcript]
  );

  useEffect(() => {
    if (diarizedSegments && !overlayStillMatches(note.transcript, diarizedSegments)) {
      setDiarizedSegments(null);
    }
  }, [diarizedSegments, note.transcript]);

  const displaySegments = useMemo<TranscriptSegment[]>(() => {
    if (isRecording) return meetingSegments ?? [];
    if (overlaySegments && overlaySegments.length > 0) return overlaySegments;
    if (meetingSegments && meetingSegments.length > 0) return meetingSegments;
    return parseTranscriptSegments(note.transcript || "");
  }, [overlaySegments, isRecording, meetingSegments, note.transcript]);

  const hasChatSegments = displaySegments.length > 0;
  const combinedInfo = useCombinedSources(note);

  const lineSplit = useMemo(
    () => lineSplitState(note, displaySegments, { isRecording, pipelineRunning: isPipelineBusy }),
    [note, displaySegments, isRecording, isPipelineBusy]
  );
  const [splitLineIndex, setSplitLineIndex] = useState<number | null>(null);
  const [splitReviewOpen, setSplitReviewOpen] = useState(false);
  const splitEntry = useMemo(
    () => splitEntryState({ note, isRecording, pipeline: notePipeline }),
    [note, isRecording, notePipeline]
  );
  const splitEntryReason =
    splitEntry.kind !== "disabled"
      ? null
      : splitEntry.reason === "transcript-not-ready"
        ? t("notes.callSplit.waitForTranscript")
        : t("notes.splitAtLine.unsafe");
  const openSplitReview = useCallback(() => {
    if (splitEntry.kind === "enabled") {
      setSplitReviewOpen(true);
      return;
    }
    if (splitEntryReason) toast({ title: splitEntryReason });
  }, [splitEntry.kind, splitEntryReason, toast]);
  const handledSplitRequestRef = useRef<number | null>(null);
  useEffect(() => {
    if (!splitRequest || splitRequest.noteId !== note.id) return;
    if (handledSplitRequestRef.current === splitRequest.nonce) return;
    handledSplitRequestRef.current = splitRequest.nonce;
    openSplitReview();
    onSplitRequestHandled?.();
  }, [splitRequest, note.id, openSplitReview, onSplitRequestHandled]);
  const handleSplitFinished = useCallback(
    (result: SplitNoteCallsResult | undefined, error?: unknown) => {
      if (result?.success) {
        toast({
          title: t("notes.callSplit.done", { count: (result.childNoteIds?.length ?? 0) + 1 }),
        });
        return;
      }
      toast({
        title: t(error ? "notes.callSplit.failedUnknown" : splitFailureKey(result?.reason)),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    },
    [t, toast]
  );

  const knownSpeakers = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ id?: number; display_name: string; email: string | null }> = [];
    for (const p of speakerProfiles) {
      const key = p.display_name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(p);
    }
    for (const segment of displaySegments) {
      if (!segment.speaker) continue;
      const name = speakerMappings[segment.speaker] || segment.speakerName;
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ display_name: name, email: null });
    }
    return list;
  }, [displaySegments, speakerMappings, speakerProfiles]);

  const parsedParticipants = useMemo<CalendarAttendee[]>(() => {
    try {
      return note.participants ? JSON.parse(note.participants) : [];
    } catch {
      return [];
    }
  }, [note.participants]);

  const refreshSpeakerProfiles = useCallback(() => {
    window.electronAPI?.getSpeakerProfiles?.().then((profiles) => {
      setSpeakerProfiles(
        (profiles || []).map((profile) => ({
          id: profile.id,
          display_name: profile.display_name,
          email: profile.email,
        }))
      );
    });
  }, []);

  const hasEnhancement = !!enhancement;
  const updateSegmentIndicator = useCallback(() => {
    const container = segmentContainerRef.current;
    if (!container) return;

    const buttons = container.querySelectorAll<HTMLButtonElement>("[data-segment-button]");
    const activeBtn = Array.from(buttons).find((btn) => btn.dataset.segmentValue === viewMode);
    if (!activeBtn) return;

    const cr = container.getBoundingClientRect();
    const br = activeBtn.getBoundingClientRect();
    setIndicatorStyle({
      width: br.width,
      height: br.height,
      transform: `translateX(${br.left - cr.left}px)`,
      opacity: 1,
    });
  }, [viewMode]);

  useEffect(() => {
    updateSegmentIndicator();
  }, [updateSegmentIndicator, hasEnhancement]);

  useEffect(() => {
    const observer = new ResizeObserver(() => updateSegmentIndicator());
    if (segmentContainerRef.current) observer.observe(segmentContainerRef.current);
    return () => observer.disconnect();
  }, [updateSegmentIndicator]);

  const prevProcessingStateRef = useRef(actionProcessingState);
  useEffect(() => {
    let cancelScheduledUpdate: (() => void) | undefined;

    if (prevProcessingStateRef.current === "processing" && actionProcessingState === "success") {
      cancelScheduledUpdate = scheduleUiUpdate(() => setViewMode("enhanced"));
    }
    prevProcessingStateRef.current = actionProcessingState;

    return cancelScheduledUpdate;
  }, [actionProcessingState, scheduleUiUpdate]);

  useEffect(() => {
    if (note.id !== prevNoteIdRef.current) {
      prevNoteIdRef.current = note.id;
      autoShowDoneRef.current = false;
      return scheduleUiUpdate(() => {
        setChatMode("hidden");
        setDiarizedSegments(null);
        setIsDiarizing(false);
        setSpeakerMappings({});
        if (!isRecording) {
          setViewMode("raw");
        }
        if (titleRef.current && titleRef.current.textContent !== note.title) {
          titleRef.current.textContent = note.title || "";
        }
        editorRef.current?.commands.focus();
      });
    }
  }, [isRecording, note.id, note.title, scheduleUiUpdate]);

  const autoMappingsRef = useRef<Record<string, string>>({});

  useEffect(() => {
    window.electronAPI?.getSpeakerMappings?.(note.id).then((mappings) => {
      const map: Record<string, string> = {};
      for (const m of mappings || []) map[m.speaker_id] = m.display_name;
      setSpeakerMappings(map);
    });
    refreshSpeakerProfiles();
  }, [note.id, refreshSpeakerProfiles]);

  // displayLabel reads the mapping before the segment, so a rename arriving from
  // outside this window leaves a stale label until the mapping state catches up.
  // The fetch above runs only when the note id changes.
  useEffect(() => {
    if (!window.electronAPI?.onSpeakerMappingsUpdated) return;
    const unsubscribe = window.electronAPI.onSpeakerMappingsUpdated((payload) => {
      const update = externalRenameUpdate(payload, note.id, autoMappingsRef.current);
      if (!update) return;
      setSpeakerMappings(update.mappings);
      if (update.clearLocalSegments) setDiarizedSegments(null);
    });
    return unsubscribe;
  }, [note.id]);

  useEffect(() => {
    if (
      !autoShowDoneRef.current &&
      embeddedChat.activeConversationId &&
      embeddedChat.messages.length > 0
    ) {
      autoShowDoneRef.current = true;
      return scheduleUiUpdate(() => setChatMode("floating"));
    }
  }, [embeddedChat.activeConversationId, embeddedChat.messages.length, scheduleUiUpdate]);

  useEffect(() => {
    if (titleRef.current && titleRef.current.textContent !== note.title) {
      titleRef.current.textContent = note.title || "";
    }
  }, [note.title]);

  const prevRecordingForDiarizationRef = useRef(false);
  useEffect(() => {
    if (prevRecordingForDiarizationRef.current && !isRecording && diarizationSessionId) {
      const cancelScheduledUpdate = scheduleUiUpdate(() => setIsDiarizing(true));
      prevRecordingForDiarizationRef.current = isRecording;
      return cancelScheduledUpdate;
    }
    prevRecordingForDiarizationRef.current = isRecording;
  }, [diarizationSessionId, isRecording, scheduleUiUpdate]);

  useEffect(() => {
    const expectedSession = diarizationSessionId;
    const cleanup = window.electronAPI?.onMeetingDiarizationComplete?.((data) => {
      const verdict = classifyDiarizationPayload(data, {
        sessionId: expectedSession,
        noteId: note.id,
      });
      const belongsToThisSession = verdict.accepted || verdict.reason === "note-mismatch";
      if (!belongsToThisSession) return;

      setIsDiarizing(false);

      if (!verdict.accepted) {
        logger.notice("Diarization result refused: it belongs to a different note", {
          payloadNoteId: data?.noteId,
          openNoteId: note.id,
          sessionId: data?.sessionId,
          segmentCount: data?.segments?.length ?? 0,
        });
        return;
      }

      if (!data?.segments?.length) return;

      // The main process has already merged this against the stored transcript and
      // written it. Persisting here too would race that write with state this
      // component may have rendered before it landed.
      const enriched = data.segments.map((s: any, i: number) => ({
        ...s,
        id: s.id || `diarized-${i}`,
      })) as TranscriptSegment[];
      setDiarizedSegments(enriched);

      logger.notice("Diarization result received", {
        noteId: note.id,
        sessionId: data?.sessionId,
        segmentCount: enriched.length,
        hasSpeakerEmbeddings: Boolean(data.speakerEmbeddings),
      });

      const autoMappings: Record<string, string> = {};
      for (const s of enriched) {
        if (s.speakerName && s.speaker) autoMappings[s.speaker] = s.speakerName;
      }
      autoMappingsRef.current = autoMappings;
      if (Object.keys(autoMappings).length > 0) {
        setSpeakerMappings((prev) => ({ ...autoMappings, ...prev }));
      }
    });
    return () => cleanup?.();
  }, [note.id, diarizationSessionId]);

  const persistDisplaySegments = useCallback(
    async (nextSegments: TranscriptSegment[], updateOverlay = true) => {
      if (!overlayStillMatches(note.transcript, nextSegments)) {
        logger.notice("Transcript write refused: the stored transcript changed under the editor", {
          noteId: note.id,
          segmentCount: nextSegments.length,
        });
        return;
      }
      if (updateOverlay) {
        setDiarizedSegments(nextSegments);
      }
      await window.electronAPI?.updateNote(note.id, {
        transcript: serializeTranscriptSegments(nextSegments),
      });
    },
    [note.id, note.transcript]
  );

  // Kept on the same side as rename: splitting them lets one overwrite the other, because
  // displaySegments prefers this local state over the stored transcript.
  const handleMergeSpeakers = useCallback(
    async (primaryId: string, targetIds: string[], primaryName: string) => {
      if (!primaryId || targetIds.length === 0) return;
      // Not while recording: the live segments are not the stored transcript, so persisting
      // them writes a mid-recording snapshot over the note. Rename already returns early here.
      if (isRecording) return;
      const nextSegments = foldSpeakersInto(
        displaySegments,
        primaryId,
        targetIds,
        primaryName || speakerMappings[primaryId] || primaryId
      ) as TranscriptSegment[];

      setSpeakerMappings((prev) => {
        const next = { ...prev };
        for (const id of targetIds) delete next[id];
        return next;
      });
      await persistDisplaySegments(nextSegments, !!overlaySegments || !isRecording);
    },
    [overlaySegments, displaySegments, isRecording, persistDisplaySegments, speakerMappings]
  );

  const handleMapSpeaker = useCallback(
    async (
      speakerId: string,
      displayName: string,
      email?: string | null,
      profileId?: number | null
    ) => {
      setSpeakerMappings((prev) => ({ ...prev, [speakerId]: displayName }));
      await window.electronAPI?.setSpeakerMapping?.(
        note.id,
        speakerId,
        displayName,
        email,
        profileId
      );

      if (isRecording) {
        onLiveSpeakerLock?.(speakerId, displayName);
        refreshSpeakerProfiles();
        return;
      }

      const currentSegments = displaySegments.map((s) =>
        s.speaker === speakerId
          ? lockTranscriptSpeaker(s, {
              speakerName: displayName,
              speaker: speakerId,
              speakerIsPlaceholder: false,
              suggestedName: undefined,
              suggestedProfileId: undefined,
            })
          : s
      );
      await persistDisplaySegments(currentSegments, !!overlaySegments || !isRecording);

      refreshSpeakerProfiles();
    },
    [
      overlaySegments,
      displaySegments,
      isRecording,
      note.id,
      onLiveSpeakerLock,
      persistDisplaySegments,
      refreshSpeakerProfiles,
    ]
  );

  const handleConfirmSuggestion = useCallback(
    async (speakerId: string, suggestedName: string, profileId: number) => {
      await handleMapSpeaker(speakerId, suggestedName, null, profileId);
    },
    [handleMapSpeaker]
  );

  const handleAttachSpeakerEmail = useCallback(
    async (profileId: number, email: string | null) => {
      const result = await window.electronAPI?.attachSpeakerEmail?.(profileId, email);
      if (result?.success) {
        refreshSpeakerProfiles();
      }
    },
    [refreshSpeakerProfiles]
  );

  const handleDismissSuggestion = useCallback(
    async (speakerId: string) => {
      const currentSegments = displaySegments.map((s) =>
        s.speaker === speakerId
          ? applyTranscriptSpeakerPatch(s, {
              suggestedName: undefined,
              suggestedProfileId: undefined,
            })
          : s
      );
      await persistDisplaySegments(currentSegments, !!overlaySegments || !isRecording);
    },
    [displaySegments, overlaySegments, isRecording, persistDisplaySegments]
  );

  const [selectedSegmentIds, setSelectedSegmentIds] = useState<Set<string>>(new Set());
  const [selectionNoteId, setSelectionNoteId] = useState(note.id);
  if (selectionNoteId !== note.id) {
    setSelectionNoteId(note.id);
    setSelectedSegmentIds(new Set());
  }

  const handleToggleSelect = useCallback((segmentId: string) => {
    setSelectedSegmentIds((prev) => {
      const next = new Set(prev);
      if (next.has(segmentId)) next.delete(segmentId);
      else next.add(segmentId);
      return next;
    });
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedSegmentIds(new Set());
  }, []);

  useEffect(() => {
    if (selectedSegmentIds.size === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClearSelection();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedSegmentIds.size, handleClearSelection]);

  const handleBulkAssignName = useCallback(
    async (displayName: string, _email?: string | null, profileId?: number) => {
      if (!selectedSegmentIds.size) return;
      const nextSegments = displaySegments.map((segment) =>
        selectedSegmentIds.has(segment.id)
          ? lockTranscriptSpeaker(segment, {
              speakerName: displayName,
              speakerIsPlaceholder: false,
              suggestedName: undefined,
              suggestedProfileId: profileId ?? undefined,
            })
          : segment
      );
      await persistDisplaySegments(nextSegments);
      handleClearSelection();
    },
    [displaySegments, selectedSegmentIds, persistDisplaySegments, handleClearSelection]
  );

  const handleTitleInput = useCallback(() => {
    if (titleRef.current) {
      const text = titleRef.current.textContent || "";
      onTitleChange(note.id, text);
    }
    markViewChosen();
  }, [onTitleChange, markViewChosen, note.id]);

  const handleTitleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      editorRef.current?.commands.focus();
    }
  }, []);

  const handleTitlePaste = useCallback((e: React.ClipboardEvent) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain").replace(/\n/g, " ");
    document.execCommand("insertText", false, text);
  }, []);

  const hadGeneratedNotesRef = useRef(hasGeneratedNotes(enhancement?.content));
  const enhancementContent = enhancement?.content;
  useEffect(() => {
    const hasNotesNow = hasGeneratedNotes(enhancementContent);
    const open = shouldOpenArrivedNotes({
      noteType: note.note_type,
      hadGeneratedNotes: hadGeneratedNotesRef.current,
      hasGeneratedNotes: hasNotesNow,
      viewMode,
      userChoseView: userChoseViewRef.current,
      isRecording,
    });
    if (!open) {
      hadGeneratedNotesRef.current = hasNotesNow;
      return;
    }
    return scheduleUiUpdate(() => {
      hadGeneratedNotesRef.current = hasNotesNow;
      setViewMode("enhanced");
    });
  }, [enhancementContent, note.note_type, viewMode, isRecording, scheduleUiUpdate]);

  const prevRecordingRef = useRef(false);
  useEffect(() => {
    if (isRecording && !prevRecordingRef.current) {
      scheduleUiUpdate(() => setViewMode("transcript"));
    }
    prevRecordingRef.current = isRecording;
  }, [isRecording, scheduleUiUpdate]);

  const handleContentChange = useCallback(
    (newValue: string) => {
      onContentChange(note.id, newValue);
    },
    [onContentChange, note.id]
  );

  const handleEnhancedChange = useCallback(
    (value: string) => {
      enhancement?.onChange(note.id, value);
    },
    [enhancement, note.id]
  );

  const handleAskSubmit = useCallback(
    (text: string) => {
      if (chatMode === "hidden") {
        setChatMode("floating");
      }
      embeddedChat.sendMessage(text);
    },
    [chatMode, embeddedChat]
  );

  const handleChatInputFocus = useCallback(() => {
    if (chatMode === "hidden") {
      setChatMode("floating");
    }
  }, [chatMode]);

  const noteDate = formatNoteDate(note.created_at);
  const shortDate = formatShortDate(note.created_at);

  return (
    <div className="flex h-full min-h-0">
      <div className="flex-1 min-w-0 flex flex-col">
        <CallSplitBanner
          note={note}
          splitEntry={splitEntry}
          onVisibleChange={setHoldsSeveralCalls}
          onOpenSplitReview={openSplitReview}
        />
        {preservedTranscriptKey && (
          <div className="mx-5 mt-3 rounded-md border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-[11px] leading-relaxed text-foreground/70">
            <span className="font-medium text-foreground/80">{t("pipeline.preserved.title")}</span>{" "}
            {t(`pipeline.preserved.${preservedTranscriptKey}`)}
          </div>
        )}
        <div className="px-5 pt-4 pb-0">
          <div
            ref={titleRef}
            contentEditable
            suppressContentEditableWarning
            onInput={handleTitleInput}
            onKeyDown={handleTitleKeyDown}
            onPaste={handleTitlePaste}
            data-placeholder={t("notes.editor.untitled")}
            className="text-base font-semibold text-foreground bg-transparent outline-none tracking-[-0.01em] empty:before:content-[attr(data-placeholder)] empty:before:text-foreground/15 empty:before:pointer-events-none"
            role="textbox"
            aria-label={t("notes.editor.noteTitle")}
          />
          <div className="flex items-center gap-2 mt-1.5">
            {shortDate && (
              <span
                className="inline-flex items-center gap-1.5 text-[11px] text-foreground/50 dark:text-foreground/35"
                title={noteDate}
              >
                <Calendar size={11} className="shrink-0" />
                {shortDate}
              </span>
            )}
            {calendarEventName && (
              <span className="inline-flex items-center gap-1.5 text-[11px] text-foreground/50 dark:text-foreground/35">
                <LinkIcon size={11} className="shrink-0" />
                <span className="truncate max-w-40">{calendarEventName}</span>
              </span>
            )}
            <NoteParticipants noteId={note.id} participants={parsedParticipants} />
            {note.note_type === "meeting" && (
              <MeetingTypePicker
                key={meetingTypeKey}
                noteId={note.id}
                currentTypeId={note.meeting_type_id ?? null}
                onTypeChange={(typeId) => {
                  (window as any).electronAPI?.setNoteMeetingType?.(note.id, typeId);
                }}
                onRegenerateNotes={(typeId) => {
                  window.electronAPI?.regenerateNotes?.(note.id, typeId);
                }}
                onCreateNew={() => setShowTypeEditor(true)}
              />
            )}
            {folders && onMoveToFolder && (
              <DropdownMenu
                onOpenChange={(open) => {
                  if (!open) {
                    setFolderSearch("");
                    setIsCreatingFolder(false);
                    setNewFolderName("");
                  }
                }}
              >
                <DropdownMenuTrigger asChild>
                  <button className="inline-flex items-center gap-1.5 text-[11px] px-1.5 py-0.5 rounded-md border border-border/70 dark:border-white/25 text-foreground/50 dark:text-foreground/35 hover:text-foreground/60 hover:border-border/60 hover:bg-foreground/3 dark:hover:text-foreground/40 dark:hover:border-white/10 dark:hover:bg-white/3 transition-all duration-150 cursor-pointer outline-none">
                    <FolderOpen size={11} className="shrink-0" />
                    {folderName || t("notes.editor.noFolder")}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" sideOffset={6} className="min-w-44 p-1">
                  {folders.length > 5 && (
                    <>
                      <div className="relative px-1.5 py-0.5">
                        <Search
                          size={9}
                          className="absolute left-3.5 top-1/2 -translate-y-1/2 text-foreground/15 pointer-events-none"
                        />
                        <input
                          value={folderSearch}
                          onChange={(e) => setFolderSearch(e.target.value)}
                          onKeyDown={(e) => e.stopPropagation()}
                          placeholder={t("notes.context.searchFolders")}
                          className="input-inline w-full pl-4.5 pr-1 py-0.5 text-xs text-foreground placeholder:text-foreground/15 outline-none border-none appearance-none"
                        />
                      </div>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <div className="overflow-y-auto max-h-48">
                    {filteredFolders.map((folder) => {
                      const isCurrent = folder.id === note.folder_id;
                      return (
                        <DropdownMenuItem
                          key={folder.id}
                          disabled={isCurrent}
                          onClick={() => onMoveToFolder(note.id, folder.id)}
                          className="text-xs gap-2 rounded-md px-2 py-1.5"
                        >
                          <FolderOpen size={11} className="text-foreground/30 shrink-0" />
                          <span className="truncate flex-1">{folder.name}</span>
                          {isCurrent && <Check size={9} className="text-primary shrink-0" />}
                        </DropdownMenuItem>
                      );
                    })}
                    {folderSearch && filteredFolders.length === 0 && (
                      <p className="text-xs text-foreground/20 text-center py-1.5">
                        {t("notes.context.noResults")}
                      </p>
                    )}
                  </div>
                  {onCreateFolderAndMove && (
                    <>
                      <DropdownMenuSeparator />
                      {isCreatingFolder ? (
                        <div className="px-1">
                          <input
                            autoFocus
                            value={newFolderName}
                            onChange={(e) => setNewFolderName(e.target.value)}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === "Enter" && newFolderName.trim()) {
                                onCreateFolderAndMove(note.id, newFolderName.trim());
                                setNewFolderName("");
                                setIsCreatingFolder(false);
                              }
                              if (e.key === "Escape") {
                                setIsCreatingFolder(false);
                                setNewFolderName("");
                              }
                            }}
                            placeholder={t("notes.folders.folderName")}
                            className="input-inline w-full px-2 py-1.5 rounded-md bg-transparent text-xs text-foreground placeholder:text-foreground/20 outline-none border-none appearance-none"
                          />
                        </div>
                      ) : (
                        <DropdownMenuItem
                          onSelect={(e) => {
                            e.preventDefault();
                            setIsCreatingFolder(true);
                          }}
                          className="text-xs gap-2 rounded-md px-2 py-1.5 text-foreground/40"
                        >
                          <Plus size={10} />
                          {t("notes.context.newFolder")}
                        </DropdownMenuItem>
                      )}
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {isSaving && (
              <span className="inline-flex items-center gap-1 text-[11px] text-foreground/30 dark:text-foreground/15 tabular-nums">
                <Loader2 size={8} className="animate-spin" />
                {t("notes.editor.saving")}
              </span>
            )}
            <div className="flex-1" />
            <div className="flex items-center gap-1">
              {(enhancement || hasMeetingTranscript || hasChatSegments || isRecording) && (
                <div
                  ref={segmentContainerRef}
                  className="relative flex items-center shrink-0 rounded-md bg-foreground/3 dark:bg-white/3 p-0.5"
                >
                  <div
                    className="absolute top-0.5 left-0 rounded bg-background dark:bg-surface-2 shadow-sm transition-[width,height,transform,opacity] duration-200 ease-out pointer-events-none"
                    style={indicatorStyle}
                  />
                  {(hasMeetingTranscript || hasChatSegments || isRecording) && (
                    <button
                      data-segment-button
                      data-segment-value="transcript"
                      onClick={() => chooseView("transcript")}
                      className={cn(
                        "relative z-1 px-1.5 h-5 rounded text-xs font-medium transition-colors duration-150 flex items-center gap-1",
                        viewMode === "transcript"
                          ? "text-foreground/60"
                          : "text-foreground/25 hover:text-foreground/40"
                      )}
                    >
                      <MessageSquareText size={10} />
                      {t("notes.editor.transcript")}
                    </button>
                  )}
                  <button
                    data-segment-button
                    data-segment-value="raw"
                    onClick={() => chooseView("raw")}
                    className={cn(
                      "relative z-1 px-1.5 h-5 rounded text-xs font-medium transition-colors duration-150 flex items-center gap-1",
                      viewMode === "raw"
                        ? "text-foreground/60"
                        : "text-foreground/25 hover:text-foreground/40"
                    )}
                  >
                    <AlignLeft size={10} />
                    {t("notes.editor.notes")}
                  </button>
                  {enhancement && (
                    <button
                      data-segment-button
                      data-segment-value="enhanced"
                      onClick={() => chooseView("enhanced")}
                      className={cn(
                        "relative z-1 px-1.5 h-5 rounded text-xs font-medium transition-colors duration-150 flex items-center gap-1",
                        viewMode === "enhanced"
                          ? "text-foreground/60"
                          : "text-foreground/25 hover:text-foreground/40"
                      )}
                    >
                      <Sparkles size={9} />
                      {t("notes.editor.enhanced")}
                      {enhancement.isStale && (
                        <span
                          className="w-1 h-1 rounded-full bg-amber-400/60"
                          title={t("notes.editor.staleIndicator")}
                        />
                      )}
                    </button>
                  )}
                </div>
              )}
              {combinedInfo && !isRecording && (
                <CombinedNoteChip info={combinedInfo} onSeparate={onSeparateCombined} />
              )}
              {note.note_type === "meeting" && !isRecording && (
                <button
                  className="shrink-0 h-6 flex items-center gap-1 px-1.5 rounded-md bg-foreground/4 dark:bg-white/5 text-foreground/50 dark:text-foreground/40 hover:text-foreground/70 hover:bg-foreground/8 dark:hover:text-foreground/60 dark:hover:bg-white/8 transition-colors duration-150 text-[11px] disabled:opacity-40 disabled:pointer-events-none"
                  onClick={handleRegenerateNotesClick}
                  onBlur={() => setPendingRegenerateNotes(false)}
                  disabled={isReprocessing}
                  title={t("notes.regenerateNotes.title")}
                >
                  <RefreshCw size={11} />
                  {pendingRegenerateNotes
                    ? t("notes.regenerateNotes.confirm")
                    : t("notes.regenerateNotes.label")}
                </button>
              )}
              {splitEntry.kind !== "hidden" && (
                <span
                  className="shrink-0"
                  title={splitEntryReason ?? t("notes.splitReview.openTitle")}
                >
                  <button
                    data-action="open-split-review"
                    className="shrink-0 h-6 flex items-center gap-1 px-1.5 rounded-md bg-foreground/4 dark:bg-white/5 text-foreground/50 dark:text-foreground/40 hover:text-foreground/70 hover:bg-foreground/8 dark:hover:text-foreground/60 dark:hover:bg-white/8 transition-colors duration-150 text-[11px] disabled:opacity-40 disabled:pointer-events-none"
                    onClick={openSplitReview}
                    disabled={splitEntry.kind === "disabled"}
                    aria-label={splitEntryReason ?? t("notes.splitReview.openTitle")}
                  >
                    <Scissors size={11} />
                    {t("notes.splitReview.open")}
                  </button>
                </span>
              )}
              {note.note_type === "meeting" &&
                !isRecording &&
                (note.system_audio_path || note.mic_audio_path) && (
                  <span
                    className="shrink-0"
                    title={
                      isSliceOfSharedRecording
                        ? t("notes.reprocess.sliceDisabled")
                        : t("notes.reprocess.title")
                    }
                  >
                    <button
                      className="shrink-0 h-6 flex items-center gap-1 px-1.5 rounded-md bg-foreground/4 dark:bg-white/5 text-foreground/50 dark:text-foreground/40 hover:text-foreground/70 hover:bg-foreground/8 dark:hover:text-foreground/60 dark:hover:bg-white/8 transition-colors duration-150 text-[11px] disabled:opacity-40 disabled:pointer-events-none"
                      onClick={handleReprocessClick}
                      onBlur={() => setPendingReprocess(false)}
                      disabled={isReprocessing || isSliceOfSharedRecording}
                    >
                      {isReprocessing ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <RotateCcw size={11} />
                      )}
                      {isReprocessing
                        ? t("notes.reprocess.inProgress")
                        : pendingReprocess
                          ? t("notes.reprocess.confirm")
                          : t("notes.reprocess.label")}
                    </button>
                  </span>
                )}
              {(onExportNote || onExportTranscript) && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      className="shrink-0 h-6 w-6 flex items-center justify-center rounded-md bg-foreground/4 dark:bg-white/5 text-foreground/50 dark:text-foreground/40 hover:text-foreground/70 hover:bg-foreground/8 dark:hover:text-foreground/60 dark:hover:bg-white/8 transition-colors duration-150"
                      aria-label={t("notes.editor.export")}
                    >
                      <Download size={11} />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" sideOffset={4}>
                    {viewMode === "transcript" && onExportTranscript ? (
                      <>
                        <DropdownMenuItem
                          onClick={() => onExportTranscript("txt")}
                          className="text-xs gap-2"
                        >
                          <FileText size={13} className="text-foreground/40" />
                          {t("notes.editor.asTranscriptText")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => onExportTranscript("srt")}
                          className="text-xs gap-2"
                        >
                          <FileText size={13} className="text-foreground/40" />
                          {t("notes.editor.asSubtitles")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => onExportTranscript("md")}
                          className="text-xs gap-2"
                        >
                          <FileText size={13} className="text-foreground/40" />
                          {t("notes.editor.asTranscriptMarkdown")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => onExportTranscript("json")}
                          className="text-xs gap-2"
                        >
                          <FileText size={13} className="text-foreground/40" />
                          {t("notes.editor.asJson")}
                        </DropdownMenuItem>
                      </>
                    ) : (
                      <>
                        <DropdownMenuItem
                          onClick={() => onExportNote?.("md")}
                          className="text-xs gap-2"
                        >
                          <FileText size={13} className="text-foreground/40" />
                          {t("notes.editor.asMarkdown")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => onExportNote?.("txt")}
                          className="text-xs gap-2"
                        >
                          <FileText size={13} className="text-foreground/40" />
                          {t("notes.editor.asPlainText")}
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
        </div>

        {viewMode === "transcript" && lineSplit.kind === "unsafe" && (
          <p className="px-5 pt-2 text-[11px] text-muted-foreground/70">
            {t("notes.splitAtLine.unsafe")}
          </p>
        )}

        <div className="flex-1 relative min-h-0">
          <div
            className="h-full overflow-y-auto"
            onPointerDownCapture={markViewChosen}
            onKeyDownCapture={markViewChosen}
          >
            {viewMode === "transcript" && (hasChatSegments || isRecording) ? (
              <MeetingTranscriptChat
                noteId={note.id}
                segments={displaySegments}
                micPartial={isRecording ? meetingMicPartial : undefined}
                systemPartial={isRecording ? meetingSystemPartial : undefined}
                speakerMappings={speakerMappings}
                speakerProfiles={knownSpeakers}
                participants={parsedParticipants}
                isRecording={isRecording}
                isDiarizing={isDiarizing}
                sessionDiarizationEnabled={sessionDiarizationEnabled}
                sessionExpectedCount={sessionExpectedCount}
                userTouchedStepper={userTouchedStepper}
                onSetSessionDiarizationEnabled={onSetSessionDiarizationEnabled}
                onSetSessionExpectedCount={onSetSessionExpectedCount}
                onMapSpeaker={handleMapSpeaker}
                onMergeSpeakers={handleMergeSpeakers}
                transcriptOriginSource={note.transcript_origin_source}
                onConfirmSuggestion={handleConfirmSuggestion}
                onDismissSuggestion={handleDismissSuggestion}
                onAttachSpeakerEmail={handleAttachSpeakerEmail}
                selectedSegmentIds={!isRecording ? selectedSegmentIds : undefined}
                onToggleSelect={!isRecording ? handleToggleSelect : undefined}
                onSplitAtLine={lineSplit.kind === "available" ? setSplitLineIndex : undefined}
                splitEarliestIndex={
                  lineSplit.kind === "available" ? lineSplit.earliestIndex : undefined
                }
                splitHintVisible={holdsSeveralCalls}
                combinedSources={combinedInfo?.sources}
                transcriptOriginMs={note.transcript_origin_ms ?? null}
              />
            ) : viewMode === "transcript" && hasMeetingTranscript ? (
              <RichTextEditor key="transcript" value={effectiveTranscript} disabled />
            ) : viewMode === "enhanced" && enhancement ? (
              <RichTextEditor
                key="enhanced"
                decorateTimestamps
                value={enhancement.content}
                onChange={handleEnhancedChange}
                editorRef={editorRef}
              />
            ) : (
              <RichTextEditor
                key="content"
                value={note.content}
                onChange={handleContentChange}
                editorRef={editorRef}
                placeholder={t("notes.editor.startWriting")}
                disabled={actionProcessingState === "processing"}
              />
            )}
          </div>
          <ActionProcessingOverlay
            currentPass={actionCurrentPass}
            totalPasses={actionTotalPasses}
            state={actionProcessingState ?? "idle"}
            actionName={actionName ?? null}
          />
          <div
            className="absolute bottom-0 left-0 right-0 h-20 pointer-events-none"
            style={{
              background: "linear-gradient(to bottom, transparent, var(--color-background))",
            }}
          />
          {!isRecording && selectedSegmentIds.size > 0 && (
            <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-20 pointer-events-auto">
              <SelectionBar
                count={selectedSegmentIds.size}
                onClear={handleClearSelection}
                speakerProfiles={knownSpeakers}
                participants={parsedParticipants}
                onAssignName={handleBulkAssignName}
                t={t}
              />
            </div>
          )}
          <NoteBottomBar
            isRecording={isRecording}
            isProcessing={isProcessing}
            onStartRecording={onStartRecording}
            onStopRecording={onStopRecording}
            onAskSubmit={handleAskSubmit}
            onInputFocus={handleChatInputFocus}
            actionPicker={isRecording ? undefined : actionPicker}
            hideInput={chatMode !== "hidden"}
            deck={isRecording ? <RecorderDeck onStop={onStopRecording} /> : undefined}
          />
          {chatMode === "floating" && (
            <EmbeddedChat
              mode="floating"
              onModeChange={setChatMode}
              messages={embeddedChat.messages}
              agentState={embeddedChat.agentState}
              onTextSubmit={embeddedChat.sendMessage}
              onCancel={embeddedChat.cancelStream}
              noteConversations={embeddedChat.noteConversations}
              activeConversationId={embeddedChat.activeConversationId}
              onSwitchConversation={embeddedChat.switchConversation}
              onNewChat={embeddedChat.startNewChat}
            />
          )}
        </div>
      </div>
      {chatMode === "sidebar" && (
        <EmbeddedChat
          mode="sidebar"
          onModeChange={setChatMode}
          messages={embeddedChat.messages}
          agentState={embeddedChat.agentState}
          onTextSubmit={embeddedChat.sendMessage}
          onCancel={embeddedChat.cancelStream}
          noteConversations={embeddedChat.noteConversations}
          activeConversationId={embeddedChat.activeConversationId}
          onSwitchConversation={embeddedChat.switchConversation}
          onNewChat={embeddedChat.startNewChat}
        />
      )}
      {splitLineIndex != null && lineSplit.kind === "available" && (
        <SplitAtLineDialog
          key={splitLineIndex}
          open
          onOpenChange={(next) => {
            if (!next) setSplitLineIndex(null);
          }}
          noteId={note.id}
          noteTitle={note.title}
          segments={displaySegments}
          clockMs={note.transcript_origin_ms ?? null}
          initialLineIndex={splitLineIndex}
        />
      )}
      {splitReviewOpen && (
        <SplitReviewSheet
          open
          onOpenChange={(next) => {
            if (!next) setSplitReviewOpen(false);
          }}
          note={note}
          displaySegments={displaySegments}
          splitBlockedReason={
            isPipelineBusy
              ? "transcript-not-ready"
              : splitEntry.kind === "disabled"
                ? splitEntry.reason
                : null
          }
          onSplitFinished={handleSplitFinished}
        />
      )}
      <MeetingTypeEditor
        open={showTypeEditor}
        onOpenChange={setShowTypeEditor}
        onSaved={() => setMeetingTypeKey((k) => k + 1)}
      />
    </div>
  );
}
