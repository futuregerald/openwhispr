import { useState, useEffect, useRef, useCallback, useMemo, useReducer } from "react";
import { useTranslation } from "react-i18next";
import {
  Plus,
  Loader2,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Trash2,
  Check,
  SquarePen,
  Search,
  Sparkles,
  ExternalLink,
  RotateCcw,
} from "lucide-react";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "../ui/dropdown-menu";
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "../ui/dialog";
import { useDialogs } from "../../hooks/useDialogs";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectSeparator,
} from "../ui/select";
import { Input } from "../ui/input";
import { useToast } from "../ui/useToast";
import NoteListItem from "./NoteListItem";
import NoteEditor from "./NoteEditor";
import ActionPicker from "./ActionPicker";
import ActionManagerDialog from "./ActionManagerDialog";
import AddNotesToFolderDialog from "./AddNotesToFolderDialog";
import CombineCallsDialog, { type CombinedOutcome } from "./CombineCallsDialog";
import CombineDeleteDialog, { type CombineDeleteRequest } from "./CombineDeleteDialog";
import { clickIntent, emptySelection, selectionReducer } from "../../helpers/noteSelection";
import type { CombineDeleteOption } from "../../types/electron";
import { useActionProcessing } from "../../hooks/useActionProcessing";
import { useSettingsStore, selectResolvedNoteFormatting } from "../../stores/settingsStore";
import { useFolderManagement } from "../../hooks/useFolderManagement";
import { useNoteDragAndDrop } from "../../hooks/useNoteDragAndDrop";
import { cn } from "../lib/utils";
import { MEETINGS_FOLDER_NAME, findDefaultFolder } from "./shared";
import logger from "../../utils/logger";
import { parseTranscriptSegments } from "../../utils/parseTranscriptSegments";
import { buildNoteActionInput } from "../../utils/noteActionInput";
import { resolveExpectedSpeakerCount } from "../../utils/participants";
import { useNotesListWidth } from "../../hooks/useNotesListWidth";
import { noteHasRecording, continuedNoteFields } from "../../helpers/recordingTarget";
import {
  useNotes,
  useActiveNoteId,
  useActiveFolderId,
  initializeNotes,
  setActiveNoteId,
  setActiveFolderId,
  removeNote,
} from "../../stores/noteStore";
import {
  useMeetingRecordingStore,
  useIsMeetingMode,
  useIsNarrowWindow,
  startRecording as storeStartRecording,
  stopRecording as storeStopRecording,
  lockSpeaker,
  setSessionDiarizationEnabled,
  setSessionExpectedCount,
} from "../../stores/meetingRecordingStore";
import { useNotesOnboarding } from "../../hooks/useNotesOnboarding";
import NotesOnboarding from "./NotesOnboarding";
import { isRegenerableNoteTitle } from "../../helpers/regenerableNoteTitle";
import { createNoteSaveQueue } from "../../helpers/noteSaveQueue";
import { meetingIdsOfKey, meetingStateKeyOf } from "../../helpers/meetingStateKey";
import { createEnhancedBaseTracker } from "../../helpers/enhancedBaseTracker";
import { usePostCallPipelineStore } from "../../stores/postCallPipelineStore";

type NoteUpdateFields = Parameters<typeof window.electronAPI.updateNote>[1];

const FOLDER_INPUT_CLASS =
  "w-full h-6 bg-foreground/5 dark:bg-white/5 rounded px-2 text-xs text-foreground outline-none border border-primary/30 focus:border-primary/50";

function makeContentHash(content: string): string {
  return String(content.length) + "-" + content.slice(0, 50);
}

interface PersonalNotesViewProps {
  onOpenSettings?: (section: string) => void;
  onOpenSearch?: () => void;
  meetingRecordingRequest?: {
    noteId: number;
    folderId: number;
    event: any;
  } | null;
  onMeetingRecordingRequestHandled?: () => void;
}

export default function PersonalNotesView({
  onOpenSettings,
  onOpenSearch,
  meetingRecordingRequest,
  onMeetingRecordingRequestHandled,
}: PersonalNotesViewProps) {
  const isMeetingMode = useIsMeetingMode();
  const isNarrowWindow = useIsNarrowWindow();
  const { t } = useTranslation();
  const notes = useNotes();
  const activeNoteId = useActiveNoteId();
  const isSidePanelLayout = isMeetingMode || (isNarrowWindow && activeNoteId != null);
  const notesList = useNotesListWidth({ enabled: !isSidePanelLayout });
  const activeFolderId = useActiveFolderId();
  const [isSaving, setIsSaving] = useState(false);
  const [localTitle, setLocalTitle] = useState("");
  const [localContent, setLocalContent] = useState("");
  const [localEnhancedContent, setLocalEnhancedContent] = useState<string | null>(null);
  const [showActionManager, setShowActionManager] = useState(false);
  const [showNewNoteDialog, setShowNewNoteDialog] = useState(false);
  const [newNoteFolderId, setNewNoteFolderId] = useState<string>("");
  const [isCreatingNewNoteFolder, setIsCreatingNewNoteFolder] = useState(false);
  const [newNoteFolderName, setNewNoteFolderName] = useState("");
  const enhancedBase = useMemo(() => createEnhancedBaseTracker(), []);
  const saveQueue = useMemo(
    () =>
      createNoteSaveQueue<NoteUpdateFields>({
        write: async (noteId, fields) => {
          setIsSaving(true);
          try {
            const result = await window.electronAPI.updateNote(
              noteId,
              enhancedBase.stamp(noteId, fields)
            );
            if (!result || result.success === false) {
              throw new Error("Note update was not applied");
            }
            enhancedBase.settle(noteId, fields.enhanced_content, result.note);
          } finally {
            setIsSaving(false);
          }
        },
        delayMs: 1000,
        onError: (err) => logger.warn("Failed to save note", { error: err.message }, "notes"),
      }),
    [enhancedBase]
  );
  const activeNoteRef = useRef<number | null>(null);
  const linkedStartInFlightRef = useRef(false);
  const [syncedNoteId, setSyncedNoteIdState] = useState<number | null>(null);
  const localContentRef = useRef(localContent);
  const localTitleRef = useRef(localTitle);
  const localEnhancedContentRef = useRef(localEnhancedContent);
  useEffect(() => {
    localContentRef.current = localContent;
    localTitleRef.current = localTitle;
  }, [localContent, localTitle]);
  useEffect(() => {
    localEnhancedContentRef.current = localEnhancedContent;
  }, [localEnhancedContent]);
  const markNoteAsSynced = (id: number | null) => {
    activeNoteRef.current = id;
    setSyncedNoteIdState(id);
  };
  const { toast } = useToast();
  const effectiveModelId = useSettingsStore((s) => selectResolvedNoteFormatting(s).model);
  const noteFilesEnabled = useSettingsStore((s) => s.noteFilesEnabled);
  const fileManagerName = navigator.platform.startsWith("Mac")
    ? "Finder"
    : navigator.platform.startsWith("Win")
      ? "Explorer"
      : "Files";
  const { isComplete: isOnboardingComplete, complete: completeOnboarding } = useNotesOnboarding();

  const isTranscribing = useMeetingRecordingStore((s) => s.isRecording);
  const realtimeTranscript = useMeetingRecordingStore((s) => s.transcript);
  const realtimeSegments = useMeetingRecordingStore((s) => s.segments);
  const micPartial = useMeetingRecordingStore((s) => s.micPartial);
  const systemPartial = useMeetingRecordingStore((s) => s.systemPartial);
  const diarizationSessionId = useMeetingRecordingStore((s) => s.diarizationSessionId);
  const sessionDiarizationEnabled = useMeetingRecordingStore((s) => s.sessionDiarizationEnabled);
  const sessionExpectedCount = useMeetingRecordingStore((s) => s.sessionExpectedCount);
  const userTouchedStepper = useMeetingRecordingStore((s) => s.userTouchedStepper);
  const recordingNoteId = useMeetingRecordingStore((s) => s.recordingNoteId);

  const {
    folders,
    folderCounts,
    isLoading,
    isCreatingFolder,
    newFolderName,
    renamingFolderId,
    renameValue,
    showAddNotesDialog,
    newFolderInputRef,
    renameInputRef,
    setIsCreatingFolder,
    setNewFolderName,
    setRenamingFolderId,
    setRenameValue,
    setShowAddNotesDialog,
    loadFolders,
    handleCreateFolder,
    handleConfirmRename,
    handleDeleteFolder,
  } = useFolderManagement();

  const { confirmDialog, showConfirmDialog, hideConfirmDialog } = useDialogs();

  const requestDeleteFolder = useCallback(
    async (folder: { id: number; name: string }) => {
      const count = folderCounts[folder.id] ?? 0;
      const restores = (await window.electronAPI.countFolderCombinedRestores?.(folder.id)) ?? 0;
      const base =
        count > 0
          ? t("notes.folders.deleteDescription", { name: folder.name, count })
          : t("notes.folders.deleteDescriptionEmpty", { name: folder.name });
      showConfirmDialog({
        title: t("notes.folders.deleteTitle"),
        description:
          restores > 0
            ? `${base} ${t("notes.folders.deleteRestoresCombined", { count: restores })}`
            : base,
        confirmText: t("notes.folders.deleteConfirm"),
        variant: "destructive",
        onConfirm: () => handleDeleteFolder(folder.id),
      });
    },
    [folderCounts, handleDeleteFolder, showConfirmDialog, t]
  );

  // Re-run the post-call pipeline on every meeting note that still has saved
  // audio. Overwrites existing generated notes, so it goes through a confirm.
  const requestReprocessAllMeetings = useCallback(() => {
    showConfirmDialog({
      title: t("notes.reprocessAll.label"),
      description: t("notes.reprocessAll.confirm"),
      confirmText: t("notes.reprocessAll.label"),
      variant: "destructive",
      onConfirm: async () => {
        const result = await window.electronAPI?.reprocessAllMeetings?.();
        const count = result?.count ?? 0;
        toast({
          title:
            count > 0 ? t("notes.reprocessAll.queued", { count }) : t("notes.reprocessAll.none"),
        });
      },
    });
  }, [showConfirmDialog, toast, t]);

  // Which pipeline step each note is stuck on, if any. Resolved in the main
  // process from the note's own columns rather than from the pipeline store,
  // which is in-memory and therefore blank for every run that failed while this
  // window was closed -- which is exactly the set of notes worth retrying.
  const [retrySteps, setRetrySteps] = useState<Record<number, string | null>>({});
  const [awaitingSplit, setAwaitingSplit] = useState<Record<number, boolean>>({});
  const pipelineEntries = usePostCallPipelineStore((state) => state.activePipelines);

  // Keyed on the ids rather than on `notes`, which is a fresh array on every
  // render — depending on it directly would re-query on every keystroke.
  const meetingStateKey = useMemo(() => meetingStateKeyOf(notes), [notes]);

  useEffect(() => {
    if (!window.electronAPI?.getNoteRetrySteps) return;
    const meetingIds = meetingIdsOfKey(meetingStateKey);
    if (meetingIds.length === 0) {
      setRetrySteps({});
      setAwaitingSplit({});
      return;
    }

    let cancelled = false;
    (async () => {
      const result = await window.electronAPI?.getNoteRetrySteps?.(meetingIds);
      if (cancelled || !result?.success) return;
      setRetrySteps(result.steps ?? {});
      setAwaitingSplit(result.awaitingSplit ?? {});
    })();

    return () => {
      cancelled = true;
    };
  }, [meetingStateKey]);

  const [splitRequest, setSplitRequest] = useState<{ noteId: number; nonce: number } | null>(null);
  const splitNonceRef = useRef(0);
  const handleSplitFromList = useCallback(
    (noteId: number) => {
      setActiveNoteId(noteId);
      splitNonceRef.current += 1;
      setSplitRequest({ noteId, nonce: splitNonceRef.current });
    },
    [setActiveNoteId]
  );
  const handleSplitRequestHandled = useCallback(() => setSplitRequest(null), []);

  // Retries just the step that failed. "Reprocess all meetings" re-runs
  // everything from re-transcription and overwrites every existing note, so it
  // was never a way to fix one meeting.
  const handleRetryPipeline = useCallback(
    async (noteId: number) => {
      const step = retrySteps[noteId];
      if (!step) return;
      const result = await window.electronAPI?.retryPipelineStep?.(noteId, step);

      // `queued: false` means this note's job was already on the queue. Saying
      // "queued for reprocessing" then would report work that did not happen.
      const title = !result?.success
        ? t("notes.context.retryFailed")
        : result.queued === false
          ? t("notes.context.retryAlreadyQueued")
          : t("notes.context.retryQueued");
      toast({ title });

      // The menu is driven by the note's stored columns, which the retry is
      // about to change. Without this the "Retry notes" item stays offered on a
      // note that is now being reprocessed.
      if (result?.success) {
        setRetrySteps((current) => ({ ...current, [noteId]: null }));
      }
    },
    [retrySteps, toast, t]
  );

  const activeNote = notes.find((n) => n.id === activeNoteId) ?? null;

  // Derive folder name and calendar event name for the metadata chips
  const activeFolderName = useMemo(() => {
    if (!activeNote?.folder_id) return null;
    return folders.find((f) => f.id === activeNote.folder_id)?.name ?? null;
  }, [activeNote?.folder_id, folders]);

  const [calendarEventName, setCalendarEventName] = useState<string | null>(null);
  useEffect(() => {
    if (!activeNote?.calendar_event_id) {
      setCalendarEventName(null);
      return;
    }
    window.electronAPI.gcalGetEvent?.(activeNote.calendar_event_id).then((result) => {
      setCalendarEventName(result?.success && result.event?.summary ? result.event.summary : null);
    });
  }, [activeNote?.calendar_event_id]);

  const startRecordingIntoLinkedNote = useCallback(
    async (source: (typeof notes)[number]) => {
      const fields = continuedNoteFields(
        source,
        t("recordingNotice.continuedSuffix"),
        t("notes.list.untitledNote")
      );
      const showFailure = () =>
        toast({
          title: t("notes.meeting.title"),
          description: t("notes.upload.batchSaveFailed"),
          variant: "destructive",
        });
      let created: (typeof notes)[number];
      let carriedWritten = false;
      try {
        const result = await window.electronAPI.saveNote(
          fields.title,
          "",
          fields.noteType,
          null,
          null,
          fields.folderId
        );
        if (!result.success || !result.note) {
          showFailure();
          return;
        }
        created = result.note;
        if (Object.keys(fields.carried).length > 0) {
          const updated = await window.electronAPI.updateNote(created.id, fields.carried);
          carriedWritten = Boolean(updated?.success);
        }
      } catch {
        showFailure();
        return;
      }
      const target = carriedWritten ? { ...created, ...fields.carried } : created;
      setActiveNoteId(created.id);
      loadFolders();
      await storeStartRecording({
        noteId: created.id,
        noteTitle: created.title ?? null,
        folderId: created.folder_id ?? null,
        seedSegments: [],
        diarizationEnabled:
          target.diarization_enabled == null ? null : target.diarization_enabled === 1,
        expectedCount: resolveExpectedSpeakerCount(target),
      });
    },
    [loadFolders, t, toast]
  );

  const startRecording = useCallback(async () => {
    if (useMeetingRecordingStore.getState().isRecording || linkedStartInFlightRef.current) return;
    const noteId = activeNoteRef.current;
    const note = notes.find((n) => n.id === noteId);
    if (note && noteHasRecording(note)) {
      linkedStartInFlightRef.current = true;
      try {
        await startRecordingIntoLinkedNote(note);
      } finally {
        linkedStartInFlightRef.current = false;
      }
      return;
    }
    const seedSegments = note?.transcript ? parseTranscriptSegments(note.transcript) : [];
    await storeStartRecording({
      noteId,
      noteTitle: note?.title ?? null,
      folderId: note?.folder_id ?? null,
      seedSegments,
      diarizationEnabled: note?.diarization_enabled == null ? null : note.diarization_enabled === 1,
      expectedCount: resolveExpectedSpeakerCount(note),
    });
  }, [notes, startRecordingIntoLinkedNote]);

  const stopRecording = useCallback(async () => {
    await storeStopRecording();
  }, []);

  useEffect(() => {
    if (activeNote && activeNote.id !== activeNoteRef.current) {
      saveQueue.flush();

      markNoteAsSynced(activeNote.id);
      setLocalTitle(activeNote.title);
      setLocalContent(activeNote.content);
      setLocalEnhancedContent(activeNote.enhanced_content ?? null);
      localTitleRef.current = activeNote.title;
      localContentRef.current = activeNote.content;
      localEnhancedContentRef.current = activeNote.enhanced_content ?? null;
      enhancedBase.reset(activeNote.id, activeNote.enhanced_digest);
    } else if (
      activeNote &&
      activeNote.id === activeNoteRef.current &&
      !saveQueue.hasPending(activeNote.id)
    ) {
      if (activeNote.title !== localTitleRef.current) setLocalTitle(activeNote.title);
      if (activeNote.content !== localContentRef.current) setLocalContent(activeNote.content);
      if ((activeNote.enhanced_content ?? null) !== localEnhancedContentRef.current) {
        setLocalEnhancedContent(activeNote.enhanced_content ?? null);
      }
      enhancedBase.reset(activeNote.id, activeNote.enhanced_digest);
    } else if (!activeNote) {
      saveQueue.flush();
      markNoteAsSynced(null);
      setLocalTitle("");
      setLocalContent("");
      setLocalEnhancedContent(null);
    }
  }, [activeNote, saveQueue, enhancedBase]);

  useEffect(() => {
    const flushOnUnload = () => saveQueue.flush();
    window.addEventListener("beforeunload", flushOnUnload);
    return () => {
      window.removeEventListener("beforeunload", flushOnUnload);
      saveQueue.flush();
    };
  }, [saveQueue]);

  const handleTitleChange = useCallback(
    (noteId: number, title: string) => {
      if (noteId === activeNoteRef.current) {
        setLocalTitle(title);
        localTitleRef.current = title;
      }
      saveQueue.schedule(noteId, { title });
    },
    [saveQueue]
  );

  const handleContentChange = useCallback(
    (noteId: number, content: string) => {
      if (noteId === activeNoteRef.current) {
        setLocalContent(content);
        localContentRef.current = content;
      }
      saveQueue.schedule(noteId, { content });
    },
    [saveQueue]
  );

  const handleEnhancedContentChange = useCallback(
    (noteId: number, content: string) => {
      if (noteId === activeNoteRef.current) {
        setLocalEnhancedContent(content);
        localEnhancedContentRef.current = content;
      }
      saveQueue.schedule(noteId, { enhanced_content: content });
    },
    [saveQueue]
  );

  const handleNewNote = useCallback(async () => {
    if (!activeFolderId) return;
    const result = await window.electronAPI.saveNote(
      t("notes.list.untitledNote"),
      "",
      "personal",
      null,
      null,
      activeFolderId
    );
    if (result.success && result.note) {
      setActiveNoteId(result.note.id);
      loadFolders();
    }
  }, [activeFolderId, loadFolders, t]);

  const handleOpenNewNoteDialog = useCallback(() => {
    const personal = findDefaultFolder(folders);
    setNewNoteFolderId(personal ? String(personal.id) : folders[0] ? String(folders[0].id) : "");
    setShowNewNoteDialog(true);
  }, [folders]);

  const handleNewNoteFolderChange = useCallback((val: string) => {
    if (val === "__create_new__") {
      setIsCreatingNewNoteFolder(true);
      return;
    }
    setNewNoteFolderId(val);
  }, []);

  const handleCreateNewNoteFolder = useCallback(async () => {
    const trimmed = newNoteFolderName.trim();
    if (!trimmed) return;
    const res = await window.electronAPI.createFolder(trimmed);
    if (res.success && res.folder) {
      await loadFolders();
      setNewNoteFolderId(String(res.folder.id));
    }
    setNewNoteFolderName("");
    setIsCreatingNewNoteFolder(false);
  }, [newNoteFolderName, loadFolders]);

  const handleConfirmNewNote = useCallback(async () => {
    const folderId = Number(newNoteFolderId);
    if (!folderId) return;
    const result = await window.electronAPI.saveNote(
      t("notes.list.untitledNote"),
      "",
      "personal",
      null,
      null,
      folderId
    );
    if (result.success && result.note) {
      setActiveFolderId(folderId);
      setActiveNoteId(result.note.id);
      loadFolders();
    }
    setShowNewNoteDialog(false);
  }, [newNoteFolderId, loadFolders, t]);

  const handleNotesAdded = useCallback(async () => {
    if (activeFolderId) {
      await initializeNotes(null, 50, activeFolderId);
    }
    loadFolders();
  }, [activeFolderId, loadFolders]);

  const [selection, dispatchSelection] = useReducer(selectionReducer, emptySelection);
  const [combineIds, setCombineIds] = useState<number[] | null>(null);
  const [deleteRequest, setDeleteRequest] = useState<CombineDeleteRequest | null>(null);
  const isMac = navigator.platform.startsWith("Mac");

  const visibleIdsKey = notes.map((n) => n.id).join(",");
  useEffect(() => {
    dispatchSelection({
      type: "prune",
      visibleIds: visibleIdsKey ? visibleIdsKey.split(",").map(Number) : [],
    });
  }, [visibleIdsKey]);

  useEffect(() => {
    if (selection.ids.length === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dispatchSelection({ type: "clear" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection.ids.length]);

  const handleNoteClick = useCallback(
    (noteId: number, event: React.MouseEvent) => {
      const intent = clickIntent(event, isMac);
      if (intent === "open") {
        dispatchSelection({ type: "clear" });
        setActiveNoteId(noteId);
        return;
      }
      event.preventDefault();
      if (intent === "toggle") {
        dispatchSelection({ type: "toggle", id: noteId });
      } else {
        dispatchSelection({ type: "range", id: noteId, orderedIds: notes.map((n) => n.id) });
      }
    },
    [isMac, notes]
  );

  const handleCombineWith = useCallback((noteId: number) => {
    dispatchSelection({ type: "start", id: noteId });
  }, []);

  const selectedNotes = useMemo(
    () => selection.ids.map((id) => notes.find((n) => n.id === id)).filter(Boolean),
    [notes, selection.ids]
  );
  const selectionBlockedReason = selectedNotes.some((n) => n?.note_type !== "meeting")
    ? t("notes.combine.selection.notMeeting")
    : isTranscribing && selection.ids.includes(recordingNoteId ?? -1)
      ? t("notes.combine.selection.recording")
      : selection.ids.length < 2
        ? t("notes.combine.ineligible.count")
        : null;

  const separateCombined = useCallback(
    async (noteId: number) => {
      await saveQueue.flush();
      saveQueue.cancel(noteId);
      const result = await window.electronAPI.separateCombinedNote?.(noteId);
      if (result?.success) {
        toast({ title: t("notes.combine.header.separated") });
        loadFolders();
      } else {
        toast({ title: t("notes.combine.header.separateFailed"), variant: "destructive" });
      }
    },
    [loadFolders, saveQueue, t, toast]
  );

  const requestSeparateCombined = useCallback(
    (noteId: number) => {
      showConfirmDialog({
        title: t("notes.combine.header.separateTitle"),
        description: t("notes.combine.header.separateConfirm"),
        confirmText: t("notes.combine.header.separate"),
        onConfirm: () => void separateCombined(noteId),
      });
    },
    [separateCombined, showConfirmDialog, t]
  );

  const handleCombined = useCallback(
    (outcome: CombinedOutcome) => {
      for (const id of outcome.sourceIds) saveQueue.cancel(id);
      dispatchSelection({ type: "clear" });
      if (outcome.folderId != null && outcome.folderId !== activeFolderId) {
        setActiveFolderId(outcome.folderId);
      }
      setActiveNoteId(outcome.combinedNoteId);
      loadFolders();
      toast({
        title: t("notes.combine.dialog.done"),
        duration: 10000,
        action: (
          <Button
            size="sm"
            variant="outline"
            data-action="undo-combine"
            onClick={() => void separateCombined(outcome.combinedNoteId)}
          >
            {t("notes.combine.dialog.undo")}
          </Button>
        ),
      });
    },
    [activeFolderId, loadFolders, saveQueue, separateCombined, t, toast]
  );

  const deleteNow = useCallback(
    async (id: number, originals?: CombineDeleteOption) => {
      await saveQueue.flush();
      saveQueue.cancel(id);
      await window.electronAPI.deleteNote(id, originals ? { originals } : undefined);
      loadFolders();
    },
    [loadFolders, saveQueue]
  );

  const handleDelete = useCallback(
    async (id: number) => {
      const note = notes.find((n) => n.id === id);
      if (note?.transcript_origin_source === "combined") {
        const info = await window.electronAPI.getCombinedSources?.(id);
        const plan = info?.deleteOptions;
        if (plan && plan.hiddenSourceCount > 0 && plan.defaultOption) {
          setDeleteRequest({
            noteId: id,
            count: plan.hiddenSourceCount,
            options: plan.options,
            defaultOption: plan.defaultOption,
          });
          return;
        }
      }
      saveQueue.cancel(id);
      await window.electronAPI.deleteNote(id);
      loadFolders();
    },
    [loadFolders, notes, saveQueue]
  );

  const handleMoveToFolder = useCallback(
    async (noteId: number, folderId: number) => {
      await window.electronAPI.updateNote(noteId, { folder_id: folderId });
      if (noteId === activeNoteId) {
        setActiveFolderId(folderId);
      } else {
        removeNote(noteId);
      }
      loadFolders();
    },
    [activeNoteId, loadFolders]
  );

  const { dragState, noteDragHandlers, folderDropHandlers } = useNoteDragAndDrop({
    onMoveToFolder: handleMoveToFolder,
    currentFolderId: activeFolderId,
  });

  const handleCreateFolderAndMove = useCallback(
    async (noteId: number, folderName: string) => {
      const result = await window.electronAPI.createFolder(folderName);
      if (result.success && result.folder) {
        await window.electronAPI.updateNote(noteId, { folder_id: result.folder.id });
        await loadFolders();
      } else if (result.error) {
        toast({
          title: t("notes.folders.couldNotCreate"),
          description: result.error,
          variant: "destructive",
        });
      }
    },
    [loadFolders, toast, t]
  );

  const {
    state: actionProcessingState,
    actionName,
    currentPass: actionCurrentPass,
    totalPasses: actionTotalPasses,
    runAction,
  } = useActionProcessing(activeNoteId ?? null);

  // The realtime transcript outlives its recording — only use it for the note it was recorded on.
  const activeNoteRawTranscript =
    (recordingNoteId === activeNote?.id ? realtimeTranscript : "") || activeNote?.transcript || "";

  const isEnhancementStale = useMemo(() => {
    if (!activeNote?.enhanced_content || !activeNote?.enhanced_at_content_hash) return false;
    const currentHash = makeContentHash(`${localContent}\n${activeNoteRawTranscript}`);
    return currentHash !== activeNote.enhanced_at_content_hash;
  }, [
    activeNote?.enhanced_content,
    activeNote?.enhanced_at_content_hash,
    localContent,
    activeNoteRawTranscript,
  ]);

  const handleExportNote = useCallback(
    async (format: "md" | "txt") => {
      if (!activeNoteId) return;
      await window.electronAPI.exportNote(activeNoteId, format);
    },
    [activeNoteId]
  );

  const handleExportTranscript = useCallback(
    async (format: "txt" | "srt" | "json" | "md") => {
      if (!activeNoteId) return;
      await window.electronAPI.exportTranscript(activeNoteId, format);
    },
    [activeNoteId]
  );

  useEffect(() => {
    if (!meetingRecordingRequest || activeNoteId !== meetingRecordingRequest.noteId) return;
    const note = notes.find((n) => n.id === meetingRecordingRequest.noteId);
    const seedSegments = note?.transcript ? parseTranscriptSegments(note.transcript) : [];
    storeStartRecording({
      noteId: meetingRecordingRequest.noteId,
      noteTitle: note?.title ?? null,
      folderId: note?.folder_id ?? meetingRecordingRequest.folderId ?? null,
      seedSegments,
      diarizationEnabled: note?.diarization_enabled == null ? null : note.diarization_enabled === 1,
      expectedCount: resolveExpectedSpeakerCount(note),
    });
    onMeetingRecordingRequestHandled?.();
  }, [meetingRecordingRequest, activeNoteId, notes, onMeetingRecordingRequestHandled]);

  const isLocalSynced = syncedNoteId === activeNote?.id;
  const isActiveNoteRecording = isTranscribing && recordingNoteId === activeNote?.id;
  const editorNote = activeNote
    ? {
        ...activeNote,
        title: isLocalSynced ? localTitle : activeNote.title,
        content: isLocalSynced ? localContent : activeNote.content,
      }
    : null;
  const editorEnhancedContent = isLocalSynced
    ? localEnhancedContent
    : (activeNote?.enhanced_content ?? null);

  if (!isOnboardingComplete) {
    return <NotesOnboarding onComplete={completeOnboarding} />;
  }

  return (
    <div ref={notesList.rootRef} className="flex h-full">
      <div
        className={cn(
          "shrink-0 overflow-hidden",
          !notesList.isResizing && "transition-[width] duration-300 ease-out"
        )}
        style={{ width: isSidePanelLayout ? 0 : notesList.width }}
      >
        <div
          className="shrink-0 border-r border-border/15 dark:border-white/4 flex flex-col h-full"
          style={{ width: notesList.width }}
        >
          <div className="px-2 pt-2 pb-1 shrink-0 space-y-0.5">
            <button
              onClick={handleOpenNewNoteDialog}
              className={cn(
                "flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-xs",
                "text-muted-foreground/80 hover:text-foreground hover:bg-foreground/5",
                "transition-colors duration-150",
                "focus:outline-none focus-visible:ring-1 focus-visible:ring-ring/30"
              )}
            >
              <SquarePen size={14} className="shrink-0" />
              {t("notes.sidebar.newNote")}
            </button>
            {onOpenSearch && (
              <button
                onClick={onOpenSearch}
                className={cn(
                  "flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-xs",
                  "text-muted-foreground/80 hover:text-foreground hover:bg-foreground/5",
                  "transition-colors duration-150",
                  "focus:outline-none focus-visible:ring-1 focus-visible:ring-ring/30"
                )}
              >
                <Search size={14} className="shrink-0" />
                {t("notes.sidebar.searchNotes")}
              </button>
            )}
            <button
              onClick={() => setShowActionManager(true)}
              className={cn(
                "flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-xs",
                "text-muted-foreground/80 hover:text-foreground hover:bg-foreground/5",
                "transition-colors duration-150",
                "focus:outline-none focus-visible:ring-1 focus-visible:ring-ring/30"
              )}
            >
              <Sparkles size={14} className="shrink-0" />
              {t("notes.sidebar.actions")}
            </button>
          </div>

          {/* Folders */}
          <div className="flex items-center justify-between px-3 py-2">
            <span className="text-xs font-medium uppercase tracking-wider text-foreground/50 dark:text-foreground/25">
              {t("notes.folders.title")}
            </span>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setIsCreatingFolder(true)}
              aria-label={t("notes.context.newFolder")}
              className="h-5 w-5 rounded-md text-muted-foreground/50 dark:text-muted-foreground/30 hover:text-foreground/60 hover:bg-foreground/5"
            >
              <Plus size={13} />
            </Button>
          </div>

          <div className="px-1.5 space-y-px">
            {folders.map((folder) => {
              const isActive = folder.id === activeFolderId;
              const isMeetings = folder.name === MEETINGS_FOLDER_NAME;
              const count = folderCounts[folder.id] || 0;
              const isRenaming = renamingFolderId === folder.id;

              if (isRenaming) {
                return (
                  <div key={folder.id} className="px-2">
                    <input
                      ref={renameInputRef}
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleConfirmRename();
                        if (e.key === "Escape") {
                          setRenamingFolderId(null);
                          setRenameValue("");
                        }
                      }}
                      onBlur={handleConfirmRename}
                      className={FOLDER_INPUT_CLASS}
                    />
                  </div>
                );
              }

              const isDragOver = dragState.dragOverFolderId === folder.id;
              const isDropSuccess = dragState.dropSuccessFolderId === folder.id;

              return (
                <button
                  key={folder.id}
                  onClick={() => setActiveFolderId(folder.id)}
                  {...folderDropHandlers(folder.id, folder.name)}
                  className={cn(
                    "group relative flex items-center gap-2 w-full h-7 px-2 rounded-md cursor-pointer text-left transition-all duration-150",
                    "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/30",
                    isActive
                      ? "bg-primary/8 dark:bg-primary/10"
                      : "hover:bg-foreground/4 dark:hover:bg-white/4",
                    isDragOver &&
                      !isMeetings &&
                      "bg-primary/12 dark:bg-primary/15 ring-1 ring-primary/25 scale-[1.02]",
                    isDropSuccess &&
                      "bg-emerald-500/10 dark:bg-emerald-400/10 ring-1 ring-emerald-500/20"
                  )}
                >
                  <FolderOpen
                    size={13}
                    className={cn(
                      "shrink-0 transition-colors duration-150",
                      isDragOver || isActive
                        ? "text-primary"
                        : "text-foreground/35 dark:text-foreground/20 group-hover:text-foreground/50 dark:group-hover:text-foreground/35"
                    )}
                  />
                  <span
                    className={cn(
                      "text-xs truncate flex-1 transition-colors duration-150",
                      isDragOver || isActive
                        ? "text-foreground font-medium"
                        : "text-foreground/50 group-hover:text-foreground/70"
                    )}
                  >
                    {folder.name}
                  </span>

                  {isDropSuccess ? (
                    <Check
                      size={10}
                      className="text-emerald-500 dark:text-emerald-400 shrink-0 animate-[scale-in_200ms_ease-out]"
                    />
                  ) : (
                    <span
                      className={cn(
                        "text-xs tabular-nums shrink-0 transition-colors group-hover:opacity-0",
                        isActive
                          ? "text-foreground/50 dark:text-foreground/30"
                          : "text-foreground/35 dark:text-foreground/15"
                      )}
                    >
                      {count > 0 ? count : ""}
                    </span>
                  )}
                  {(!folder.is_default || noteFilesEnabled || isMeetings) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <span
                          role="button"
                          tabIndex={-1}
                          onClick={(e) => e.stopPropagation()}
                          className="h-4 w-4 flex items-center justify-center rounded-sm opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100 transition-opacity absolute right-1.5 text-foreground/25 hover:text-foreground/50 cursor-pointer"
                        >
                          <MoreHorizontal size={11} />
                        </span>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" sideOffset={4} className="min-w-32">
                        {isMeetings && (
                          <DropdownMenuItem
                            onClick={(e) => {
                              e.stopPropagation();
                              requestReprocessAllMeetings();
                            }}
                            className="text-xs gap-2 rounded-md px-2 py-1"
                          >
                            <RotateCcw size={11} className="text-muted-foreground/60" />
                            {t("notes.reprocessAll.label")}
                          </DropdownMenuItem>
                        )}
                        {isMeetings && (noteFilesEnabled || !folder.is_default) && (
                          <DropdownMenuSeparator />
                        )}
                        {noteFilesEnabled && (
                          <DropdownMenuItem
                            onClick={(e) => {
                              e.stopPropagation();
                              window.electronAPI?.showFolderInExplorer?.(folder.name);
                            }}
                            className="text-xs gap-2 rounded-md px-2 py-1"
                          >
                            <ExternalLink size={11} className="text-muted-foreground/60" />
                            {t("notes.context.showInFileManager", { manager: fileManagerName })}
                          </DropdownMenuItem>
                        )}
                        {!folder.is_default && (
                          <>
                            {noteFilesEnabled && <DropdownMenuSeparator />}
                            <DropdownMenuItem
                              onClick={(e) => {
                                e.stopPropagation();
                                setRenamingFolderId(folder.id);
                                setRenameValue(folder.name);
                              }}
                              className="text-xs gap-2 rounded-md px-2 py-1"
                            >
                              <Pencil size={11} className="text-muted-foreground/60" />
                              {t("notes.context.rename")}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={(e) => {
                                e.stopPropagation();
                                requestDeleteFolder(folder);
                              }}
                              className="text-xs gap-2 rounded-md px-2 py-1 text-destructive focus:text-destructive focus:bg-destructive/10"
                            >
                              <Trash2 size={11} />
                              {t("notes.context.delete")}
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </button>
              );
            })}

            {isCreatingFolder && (
              <div className="px-2">
                <input
                  ref={newFolderInputRef}
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleCreateFolder();
                    if (e.key === "Escape") {
                      setIsCreatingFolder(false);
                      setNewFolderName("");
                    }
                  }}
                  onBlur={handleCreateFolder}
                  placeholder={t("notes.folders.folderName")}
                  className={cn(FOLDER_INPUT_CLASS, "placeholder:text-foreground/20")}
                />
              </div>
            )}
          </div>

          <div className="mx-3 h-px bg-border/10 dark:bg-white/4 my-2" />

          {/* Notes list */}
          <div className="flex items-center justify-between px-3 py-1">
            <span className="text-xs font-medium uppercase tracking-wider text-foreground/50 dark:text-foreground/25">
              {t("notes.list.title")}
            </span>
            <Button
              variant="ghost"
              size="icon"
              onClick={handleNewNote}
              aria-label={t("notes.list.newNote")}
              className="h-5 w-5 rounded-md text-muted-foreground/50 dark:text-muted-foreground/30 hover:text-foreground/60 hover:bg-foreground/5"
            >
              <Plus size={13} />
            </Button>
          </div>

          <div className="flex-1 overflow-y-auto">
            {isLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 size={12} className="animate-spin text-foreground/15" />
              </div>
            ) : notes.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 px-4">
                <svg
                  className="text-foreground dark:text-white mb-3"
                  width="40"
                  height="36"
                  viewBox="0 0 40 36"
                  fill="none"
                >
                  <rect
                    x="12"
                    y="1"
                    width="20"
                    height="26"
                    rx="2"
                    transform="rotate(5 22 14)"
                    fill="currentColor"
                    fillOpacity={0.025}
                    stroke="currentColor"
                    strokeOpacity={0.06}
                  />
                  <rect
                    x="8"
                    y="3"
                    width="20"
                    height="26"
                    rx="2"
                    fill="currentColor"
                    fillOpacity={0.04}
                    stroke="currentColor"
                    strokeOpacity={0.08}
                  />
                  <rect
                    x="12"
                    y="9"
                    width="10"
                    height="1.5"
                    rx="0.75"
                    fill="currentColor"
                    fillOpacity={0.07}
                  />
                  <rect
                    x="12"
                    y="13"
                    width="12"
                    height="1.5"
                    rx="0.75"
                    fill="currentColor"
                    fillOpacity={0.05}
                  />
                  <rect
                    x="12"
                    y="17"
                    width="8"
                    height="1.5"
                    rx="0.75"
                    fill="currentColor"
                    fillOpacity={0.04}
                  />
                </svg>
                <p className="text-xs text-foreground/50 dark:text-foreground/25 mb-3">
                  {t("notes.empty.emptyFolder")}
                </p>
                <div className="flex flex-col gap-1.5 w-full max-w-36">
                  <button
                    onClick={handleNewNote}
                    className="flex items-center justify-center gap-1.5 h-6 rounded-md bg-primary/8 dark:bg-primary/10 border border-primary/12 dark:border-primary/15 text-xs font-medium text-primary/70 hover:bg-primary/12 hover:text-primary hover:border-primary/20 transition-colors"
                  >
                    <Plus size={10} />
                    {t("notes.empty.createNote")}
                  </button>
                  <button
                    onClick={() => setShowAddNotesDialog(true)}
                    className="flex items-center justify-center gap-1.5 h-6 rounded-md border border-foreground/8 dark:border-white/8 text-xs text-foreground/40 hover:text-foreground/60 hover:border-foreground/15 hover:bg-foreground/3 dark:hover:bg-white/3 transition-colors"
                  >
                    {t("notes.addToFolder.addExisting")}
                  </button>
                </div>
              </div>
            ) : (
              notes.map((note) => (
                <NoteListItem
                  key={note.id}
                  note={note}
                  isActive={note.id === activeNoteId}
                  onClick={(event) => handleNoteClick(note.id, event)}
                  isSelected={selection.ids.includes(note.id)}
                  onCombineWith={handleCombineWith}
                  onDelete={handleDelete}
                  folders={folders}
                  currentFolderId={activeFolderId}
                  onMoveToFolder={handleMoveToFolder}
                  onCreateFolderAndMove={handleCreateFolderAndMove}
                  dragHandlers={noteDragHandlers(note.id, note.title)}
                  isDragging={dragState.draggingNoteId === note.id}
                  noteFilesEnabled={noteFilesEnabled}
                  retryStep={retrySteps[note.id] ?? null}
                  awaitingSplit={
                    awaitingSplit[note.id] === true ||
                    pipelineEntries[note.id]?.awaitingSplit === true
                  }
                  onRetryPipeline={handleRetryPipeline}
                  onSplit={handleSplitFromList}
                  isRecording={isTranscribing && recordingNoteId === note.id}
                />
              ))
            )}
          </div>
          {selection.ids.length > 0 && (
            <div
              data-selection-bar
              className="shrink-0 border-t border-border/15 dark:border-white/4 px-3 py-2 space-y-1.5"
            >
              <p className="text-xs text-foreground/60">
                {t("notes.combine.selection.count", { count: selection.ids.length })}
              </p>
              <div className="flex items-center gap-1.5">
                <span className="flex-1" title={selectionBlockedReason ?? undefined}>
                  <Button
                    size="sm"
                    className="w-full h-7 text-xs"
                    data-action="combine-selected"
                    disabled={selectionBlockedReason != null}
                    onClick={() => setCombineIds([...selection.ids])}
                  >
                    {t("notes.combine.selection.combine", { count: selection.ids.length })}
                  </Button>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  data-action="clear-selection"
                  onClick={() => dispatchSelection({ type: "clear" })}
                >
                  {t("notes.combine.selection.clear")}
                </Button>
              </div>
              {selectionBlockedReason && selection.ids.length >= 2 && (
                <p className="text-[11px] text-muted-foreground">{selectionBlockedReason}</p>
              )}
            </div>
          )}
        </div>
      </div>

      {!isSidePanelLayout && (
        <div className="relative w-0 shrink-0 z-10">
          <div
            {...notesList.handleProps}
            aria-label={t("notes.list.resizeHandle")}
            className={cn(
              "absolute inset-y-0 -left-0.75 w-1.5 cursor-col-resize touch-none",
              "transition-colors duration-150 hover:bg-primary/15 focus:outline-none focus-visible:bg-primary/25",
              notesList.isResizing && "bg-primary/25"
            )}
          />
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {editorNote ? (
          <>
            <NoteEditor
              key={editorNote.id}
              note={editorNote}
              onTitleChange={handleTitleChange}
              onContentChange={handleContentChange}
              isSaving={isSaving}
              isRecording={isActiveNoteRecording}
              isProcessing={false}
              onStartRecording={startRecording}
              onStopRecording={stopRecording}
              onExportNote={handleExportNote}
              onExportTranscript={handleExportTranscript}
              enhancement={
                editorEnhancedContent
                  ? {
                      content: editorEnhancedContent,
                      isStale: isEnhancementStale,
                      onChange: handleEnhancedContentChange,
                    }
                  : undefined
              }
              diarizationSessionId={diarizationSessionId}
              meetingTranscript={isActiveNoteRecording ? realtimeTranscript : ""}
              meetingSegments={isActiveNoteRecording ? realtimeSegments : []}
              meetingMicPartial={isActiveNoteRecording ? micPartial : ""}
              meetingSystemPartial={isActiveNoteRecording ? systemPartial : ""}
              onLiveSpeakerLock={lockSpeaker}
              liveTranscript={isActiveNoteRecording ? realtimeTranscript : ""}
              sessionDiarizationEnabled={sessionDiarizationEnabled}
              sessionExpectedCount={sessionExpectedCount}
              userTouchedStepper={userTouchedStepper}
              onSetSessionDiarizationEnabled={setSessionDiarizationEnabled}
              onSetSessionExpectedCount={setSessionExpectedCount}
              folderName={activeFolderName}
              calendarEventName={calendarEventName}
              folders={folders}
              onMoveToFolder={handleMoveToFolder}
              onCreateFolderAndMove={handleCreateFolderAndMove}
              splitRequest={splitRequest}
              onSplitRequestHandled={handleSplitRequestHandled}
              onSeparateCombined={requestSeparateCombined}
              actionProcessingState={actionProcessingState}
              actionCurrentPass={actionCurrentPass}
              actionTotalPasses={actionTotalPasses}
              actionName={actionName}
              actionPicker={
                <ActionPicker
                  onRunAction={(action) => {
                    if (!editorNote) return;
                    const noteContent = editorNote.content;
                    const hasNotes = !!noteContent.trim();
                    if (!hasNotes && !activeNoteRawTranscript) return;

                    let isMeetingNote = false;
                    // Carried through to the action so a local run can split a
                    // long transcript on segment boundaries rather than failing.
                    let labelledSegments: Array<{ label: string; text: string }> = [];
                    if (activeNoteRawTranscript) {
                      const segments = parseTranscriptSegments(activeNoteRawTranscript);
                      if (segments.length > 0) {
                        isMeetingNote = true;
                        labelledSegments = segments.map((s) => ({
                          label:
                            s.source === "mic" ? t("notes.speaker.you") : t("notes.speaker.them"),
                          text: s.text,
                        }));
                      }
                    }

                    const { promptText, localRunnerNoteContent } = buildNoteActionInput({
                      notes: noteContent,
                      rawTranscript: activeNoteRawTranscript,
                      labelledSegments,
                    });
                    runAction(
                      action,
                      promptText,
                      makeContentHash(`${noteContent}\n${activeNoteRawTranscript}`),
                      {
                        modelId: effectiveModelId,
                        isMeetingNote,
                        segments: labelledSegments,
                        localRunnerNoteContent,
                        allowTitleGeneration: isRegenerableNoteTitle(
                          editorNote.title,
                          [
                            t("notes.list.untitledNote"),
                            t("notes.list.newNote"),
                            t("notes.sidebar.newNote"),
                          ],
                          calendarEventName
                        ),
                      }
                    );
                  }}
                  onManageActions={() => setShowActionManager(true)}
                  disabled={
                    (!editorNote?.content?.trim() &&
                      !realtimeTranscript &&
                      !activeNote?.transcript) ||
                    actionProcessingState === "processing"
                  }
                />
              }
            />
            <ActionManagerDialog open={showActionManager} onOpenChange={setShowActionManager} />
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center -mt-6">
            <svg
              className="text-foreground dark:text-white mb-5"
              width="72"
              height="64"
              viewBox="0 0 72 64"
              fill="none"
            >
              <rect
                x="22"
                y="2"
                width="32"
                height="42"
                rx="3"
                transform="rotate(6 38 23)"
                fill="currentColor"
                fillOpacity={0.025}
                stroke="currentColor"
                strokeOpacity={0.06}
              />
              <rect
                x="18"
                y="5"
                width="32"
                height="42"
                rx="3"
                transform="rotate(3 34 26)"
                fill="currentColor"
                fillOpacity={0.04}
                stroke="currentColor"
                strokeOpacity={0.08}
              />
              <rect
                x="14"
                y="8"
                width="32"
                height="42"
                rx="3"
                fill="currentColor"
                fillOpacity={0.05}
                stroke="currentColor"
                strokeOpacity={0.1}
              />
              <rect
                x="20"
                y="16"
                width="16"
                height="2"
                rx="1"
                fill="currentColor"
                fillOpacity={0.08}
              />
              <rect
                x="20"
                y="21"
                width="20"
                height="2"
                rx="1"
                fill="currentColor"
                fillOpacity={0.06}
              />
              <rect
                x="20"
                y="26"
                width="12"
                height="2"
                rx="1"
                fill="currentColor"
                fillOpacity={0.05}
              />
              <rect
                x="20"
                y="31"
                width="18"
                height="2"
                rx="1"
                fill="currentColor"
                fillOpacity={0.04}
              />
              <circle
                cx="54"
                cy="50"
                r="5"
                fill="currentColor"
                fillOpacity={0.03}
                stroke="currentColor"
                strokeOpacity={0.06}
              />
              <path
                d="M51.5 50L53 51.5L56.5 48"
                stroke="currentColor"
                strokeOpacity={0.12}
                strokeWidth={1.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {notes.length === 0 ? (
              <>
                <h3 className="text-xs font-semibold text-foreground/60 mb-1">
                  {t("notes.empty.title")}
                </h3>
                <p className="text-xs text-foreground/50 dark:text-foreground/25 text-center max-w-55 mb-4">
                  {t("notes.empty.description")}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleNewNote}
                    className="flex items-center gap-1.5 px-4 h-7 rounded-md bg-primary/8 dark:bg-primary/10 border border-primary/12 dark:border-primary/15 text-xs font-medium text-primary/70 hover:bg-primary/12 hover:text-primary hover:border-primary/20 transition-colors"
                  >
                    <Plus size={11} />
                    {t("notes.empty.createNote")}
                  </button>
                  <button
                    onClick={() => setShowAddNotesDialog(true)}
                    className="flex items-center gap-1.5 px-4 h-7 rounded-md border border-foreground/8 dark:border-white/8 text-xs text-foreground/40 hover:text-foreground/60 hover:border-foreground/15 hover:bg-foreground/3 dark:hover:bg-white/3 transition-colors"
                  >
                    {t("notes.addToFolder.addExisting")}
                  </button>
                </div>
              </>
            ) : (
              <>
                <h3 className="text-xs font-semibold text-foreground/60 mb-1">
                  {t("notes.empty.selectTitle")}
                </h3>
                <p className="text-xs text-foreground/50 dark:text-foreground/25 text-center max-w-50">
                  {t("notes.empty.selectDescription")}
                </p>
              </>
            )}
          </div>
        )}
      </div>

      {activeFolderId && (
        <AddNotesToFolderDialog
          open={showAddNotesDialog}
          onOpenChange={setShowAddNotesDialog}
          targetFolderId={activeFolderId}
          onNotesAdded={handleNotesAdded}
        />
      )}

      <Dialog
        open={showNewNoteDialog}
        onOpenChange={(open) => {
          setShowNewNoteDialog(open);
          if (!open) {
            setIsCreatingNewNoteFolder(false);
            setNewNoteFolderName("");
          }
        }}
      >
        <DialogContent className="sm:max-w-95 p-6 gap-5">
          <DialogHeader>
            <DialogTitle>
              {isCreatingNewNoteFolder ? t("notes.upload.newFolder") : t("notes.sidebar.newNote")}
            </DialogTitle>
          </DialogHeader>

          {isCreatingNewNoteFolder ? (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground/50">
                {t("notes.upload.folderName")}
              </label>
              <Input
                value={newNoteFolderName}
                onChange={(e) => setNewNoteFolderName(e.target.value)}
                placeholder={t("notes.folders.folderName")}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreateNewNoteFolder();
                }}
              />
            </div>
          ) : (
            folders.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground/50">
                  {t("notes.folders.title")}
                </label>
                <Select value={newNoteFolderId} onValueChange={handleNewNoteFolderChange}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("notes.upload.selectFolder")} />
                  </SelectTrigger>
                  <SelectContent>
                    {folders.map((f) => (
                      <SelectItem key={f.id} value={String(f.id)}>
                        {f.name}
                      </SelectItem>
                    ))}
                    <SelectSeparator />
                    <SelectItem value="__create_new__">
                      <span className="flex items-center gap-1.5 text-primary/60">
                        <Plus size={13} />
                        {t("notes.upload.newFolder")}
                      </span>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )
          )}

          <DialogFooter>
            {isCreatingNewNoteFolder ? (
              <>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setIsCreatingNewNoteFolder(false);
                    setNewNoteFolderName("");
                  }}
                >
                  {t("common.back")}
                </Button>
                <Button onClick={handleCreateNewNoteFolder} disabled={!newNoteFolderName.trim()}>
                  {t("notes.upload.create")}
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={() => setShowNewNoteDialog(false)}>
                  {t("notes.upload.cancel")}
                </Button>
                <Button onClick={handleConfirmNewNote} disabled={!newNoteFolderId}>
                  {t("notes.upload.create")}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CombineCallsDialog
        open={combineIds != null}
        sourceIds={combineIds ?? []}
        folders={folders}
        onOpenChange={(open) => {
          if (!open) setCombineIds(null);
        }}
        onBeforeCombine={() => saveQueue.flush()}
        onCombined={handleCombined}
      />

      <CombineDeleteDialog
        request={deleteRequest}
        onOpenChange={(open) => {
          if (!open) setDeleteRequest(null);
        }}
        onConfirm={(noteId, originals) => {
          setDeleteRequest(null);
          void deleteNow(noteId, originals);
        }}
      />

      <ConfirmDialog
        open={confirmDialog.open}
        onOpenChange={(open) => !open && hideConfirmDialog()}
        title={confirmDialog.title}
        description={confirmDialog.description}
        confirmText={confirmDialog.confirmText}
        cancelText={confirmDialog.cancelText}
        onConfirm={confirmDialog.onConfirm}
        variant={confirmDialog.variant}
      />
    </div>
  );
}
