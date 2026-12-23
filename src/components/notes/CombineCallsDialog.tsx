import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Search, X, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Button } from "../ui/button";
import { cn } from "../lib/utils";
import { normalizeDbDate } from "../../utils/dateFormatting";
import { isRegenerableNoteTitle } from "../../helpers/regenerableNoteTitle";
import type {
  CombineEligibility,
  CombineTitleChoice,
  FolderItem,
  NoteItem,
} from "../../types/electron";

type TitleKind = "source" | "custom" | "generate";

interface MeetingTypeOption {
  id: number;
  name: string;
}

export interface CombinedOutcome {
  combinedNoteId: number;
  sourceIds: number[];
  folderId: number | null;
}

interface CombineCallsDialogProps {
  open: boolean;
  sourceIds: number[];
  folders: FolderItem[];
  onOpenChange: (open: boolean) => void;
  onBeforeCombine?: () => Promise<void> | void;
  onCombined: (outcome: CombinedOutcome) => void;
}

const FIELD_CLASS =
  "w-full h-8 rounded-md bg-foreground/[0.03] dark:bg-white/[0.04] border border-foreground/8 dark:border-white/8 px-2 text-xs text-foreground outline-none focus:border-primary/30 transition-colors";

const formatLength = (seconds: number | null | undefined) => {
  if (!Number.isFinite(seconds) || seconds == null || seconds <= 0) return "–";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(h > 0 ? 2 : 1, "0");
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
};

const speakerCountOf = (note: NoteItem) => {
  try {
    const segments = JSON.parse(note.transcript || "[]");
    if (!Array.isArray(segments)) return 0;
    return new Set(segments.map((segment) => segment?.speaker).filter(Boolean)).size;
  } catch {
    return 0;
  }
};

const byCreatedAt = (a: NoteItem, b: NoteItem) =>
  a.created_at === b.created_at ? a.id - b.id : a.created_at < b.created_at ? -1 : 1;

export default function CombineCallsDialog({
  open,
  sourceIds,
  folders,
  onOpenChange,
  onBeforeCombine,
  onCombined,
}: CombineCallsDialogProps) {
  const { t } = useTranslation();
  const [ids, setIds] = useState<number[]>([]);
  const [notesById, setNotesById] = useState<Record<number, NoteItem>>({});
  const [eligibility, setEligibility] = useState<CombineEligibility | null>(null);
  const [meetingTypes, setMeetingTypes] = useState<MeetingTypeOption[]>([]);
  const [titleKind, setTitleKind] = useState<TitleKind>("generate");
  const [titleSourceId, setTitleSourceId] = useState<number | null>(null);
  const [customTitle, setCustomTitle] = useState("");
  const [meetingTypeId, setMeetingTypeId] = useState("");
  const [folderId, setFolderId] = useState("");
  const [defaultsApplied, setDefaultsApplied] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [candidates, setCandidates] = useState<NoteItem[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    setIds([...new Set(sourceIds)]);
    setNotesById({});
    setEligibility(null);
    setDefaultsApplied(false);
    setIsAdding(false);
    setSearch("");
    setCustomTitle("");
    setFailed(false);
    (window as any).electronAPI
      ?.getMeetingTypes?.()
      .then((result: MeetingTypeOption[]) => setMeetingTypes(Array.isArray(result) ? result : []));
  }, [open, sourceIds]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      const loaded = await Promise.all(ids.map((id) => window.electronAPI.getNote(id)));
      if (cancelled) return;
      const next: Record<number, NoteItem> = {};
      loaded.forEach((note, index) => {
        if (note) next[ids[index]] = note;
      });
      setNotesById(next);
      const result = await window.electronAPI.checkCombineEligibility?.(ids);
      if (!cancelled) setEligibility(result ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, ids]);

  const orderedNotes = useMemo(
    () =>
      ids
        .map((id) => notesById[id])
        .filter((note): note is NoteItem => Boolean(note))
        .sort(byCreatedAt),
    [ids, notesById]
  );

  useEffect(() => {
    if (!open || defaultsApplied || ids.length === 0) return;
    if (orderedNotes.length !== ids.length) return;
    const earliest = orderedNotes[0];
    const placeholders = [
      t("notes.list.untitledNote"),
      t("notes.list.newNote"),
      t("notes.sidebar.newNote"),
    ];
    const everyTitleIsPlaceholder = orderedNotes.every(
      (note) =>
        note.title_generated_hash != null || isRegenerableNoteTitle(note.title, placeholders)
    );
    setTitleKind(everyTitleIsPlaceholder ? "generate" : "source");
    setTitleSourceId(earliest.id);
    setMeetingTypeId(earliest.meeting_type_id != null ? String(earliest.meeting_type_id) : "");
    setFolderId(earliest.folder_id != null ? String(earliest.folder_id) : "");
    setDefaultsApplied(true);
  }, [open, defaultsApplied, ids, orderedNotes, t]);

  useEffect(() => {
    if (!isAdding) return;
    let cancelled = false;
    window.electronAPI.getNotes("meeting", 500, null).then((rows) => {
      if (!cancelled) setCandidates(rows ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [isAdding]);

  const filteredCandidates = useMemo(() => {
    const query = search.trim().toLowerCase();
    return candidates
      .filter((note) => !ids.includes(note.id))
      .filter((note) => !query || (note.title || "").toLowerCase().includes(query))
      .slice(0, 30);
  }, [candidates, ids, search]);

  const problemOf = useCallback(
    (noteId: number) => eligibility?.problems?.find((problem) => problem.noteId === noteId),
    [eligibility]
  );
  const generalProblem = eligibility?.problems?.find((problem) => problem.noteId == null);

  const removeCall = useCallback((noteId: number) => {
    setIds((current) => current.filter((id) => id !== noteId));
  }, []);

  const addCall = useCallback((note: NoteItem) => {
    setNotesById((current) => ({ ...current, [note.id]: note }));
    setIds((current) => (current.includes(note.id) ? current : [...current, note.id]));
    setIsAdding(false);
    setSearch("");
  }, []);

  const titleChoice = (): CombineTitleChoice => {
    if (titleKind === "source" && titleSourceId != null && ids.includes(titleSourceId)) {
      return { kind: "source", noteId: titleSourceId };
    }
    if (titleKind === "custom" && customTitle.trim()) {
      return { kind: "custom", text: customTitle.trim() };
    }
    return { kind: "generate" };
  };

  const canSubmit = !isSubmitting && ids.length >= 2 && eligibility?.ok === true;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setIsSubmitting(true);
    setFailed(false);
    try {
      await onBeforeCombine?.();
      const chosenFolder = folderId ? Number(folderId) : null;
      const result = await window.electronAPI.combineNotes?.({
        sourceIds: ids,
        title: titleChoice(),
        meetingTypeId: meetingTypeId ? Number(meetingTypeId) : null,
        ...(chosenFolder != null ? { folderId: chosenFolder } : {}),
      });
      if (result?.success && result.combinedNoteId != null) {
        onCombined({
          combinedNoteId: result.combinedNoteId,
          sourceIds: result.sourceIds ?? ids,
          folderId: chosenFolder,
        });
        onOpenChange(false);
        return;
      }
      if (result?.problems) setEligibility({ ok: false, problems: result.problems });
      setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-120 p-6 gap-4" data-dialog="combine-calls">
        <DialogHeader>
          <DialogTitle>{t("notes.combine.dialog.title")}</DialogTitle>
          <p className="text-xs text-muted-foreground">{t("notes.combine.dialog.intro")}</p>
        </DialogHeader>

        <div className="space-y-1 max-h-56 overflow-y-auto">
          {orderedNotes.map((note) => {
            const problem = problemOf(note.id);
            return (
              <div
                key={note.id}
                data-combine-call={note.id}
                className="flex items-start gap-2 rounded-md border border-foreground/8 dark:border-white/8 px-2 py-1.5"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-foreground truncate">
                    {note.title || t("notes.list.untitled")}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {t("notes.combine.dialog.callLine", {
                      time: normalizeDbDate(note.created_at).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      }),
                      length: formatLength(note.audio_duration_seconds),
                      speakers: speakerCountOf(note),
                    })}
                  </p>
                  {problem && (
                    <p
                      data-combine-problem={problem.reason}
                      className="text-[11px] text-destructive"
                    >
                      {t(`notes.combine.ineligible.${problem.reason}`)}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  data-action="remove-call"
                  onClick={() => removeCall(note.id)}
                  aria-label={t("notes.combine.dialog.remove")}
                  title={t("notes.combine.dialog.remove")}
                  className="shrink-0 h-5 w-5 flex items-center justify-center rounded text-foreground/40 hover:text-foreground hover:bg-foreground/5"
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>

        {isAdding ? (
          <div className="space-y-1">
            <div className="relative">
              <Search
                size={12}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-foreground/25"
              />
              <input
                autoFocus
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("notes.combine.dialog.addCallSearch")}
                className={cn(FIELD_CLASS, "pl-7")}
              />
            </div>
            <div className="max-h-36 overflow-y-auto">
              {filteredCandidates.length === 0 ? (
                <p className="text-[11px] text-muted-foreground py-2 text-center">
                  {t("notes.combine.dialog.addCallEmpty")}
                </p>
              ) : (
                filteredCandidates.map((note) => (
                  <button
                    key={note.id}
                    type="button"
                    data-add-call={note.id}
                    onClick={() => addCall(note)}
                    className="w-full text-left px-2 py-1 rounded text-xs hover:bg-foreground/5 truncate"
                  >
                    {note.title || t("notes.list.untitled")}
                  </button>
                ))
              )}
            </div>
          </div>
        ) : (
          <button
            type="button"
            data-action="add-call"
            onClick={() => setIsAdding(true)}
            className="flex items-center gap-1.5 text-xs text-primary/70 hover:text-primary"
          >
            <Plus size={11} />
            {t("notes.combine.dialog.addCall")}
          </button>
        )}

        <fieldset className="space-y-1.5">
          <legend className="text-xs font-medium text-foreground/50 mb-1">
            {t("notes.combine.dialog.titleLabel")}
          </legend>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="radio"
              name="combine-title"
              checked={titleKind === "source"}
              onChange={() => setTitleKind("source")}
            />
            {t("notes.combine.dialog.titleFromCall")}
          </label>
          {titleKind === "source" && (
            <select
              value={titleSourceId ?? ""}
              onChange={(event) => setTitleSourceId(Number(event.target.value))}
              className={FIELD_CLASS}
            >
              {orderedNotes.map((note) => (
                <option key={note.id} value={note.id}>
                  {note.title || t("notes.list.untitled")}
                </option>
              ))}
            </select>
          )}
          <label className="flex items-center gap-2 text-xs">
            <input
              type="radio"
              name="combine-title"
              checked={titleKind === "custom"}
              onChange={() => setTitleKind("custom")}
            />
            {t("notes.combine.dialog.titleCustom")}
          </label>
          {titleKind === "custom" && (
            <input
              value={customTitle}
              onChange={(event) => setCustomTitle(event.target.value)}
              placeholder={t("notes.combine.dialog.titlePlaceholder")}
              className={FIELD_CLASS}
            />
          )}
          <label className="flex items-center gap-2 text-xs">
            <input
              type="radio"
              name="combine-title"
              checked={titleKind === "generate"}
              onChange={() => setTitleKind("generate")}
            />
            {t("notes.combine.dialog.titleGenerate")}
          </label>
        </fieldset>

        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1 text-xs font-medium text-foreground/50">
            <span>{t("notes.combine.dialog.meetingType")}</span>
            <select
              value={meetingTypeId}
              onChange={(event) => setMeetingTypeId(event.target.value)}
              className={FIELD_CLASS}
            >
              <option value="">{t("notes.combine.dialog.noMeetingType")}</option>
              {meetingTypes.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-foreground/50">
            <span>{t("notes.combine.dialog.folder")}</span>
            <select
              value={folderId}
              onChange={(event) => setFolderId(event.target.value)}
              className={FIELD_CLASS}
            >
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {generalProblem && (
          <p className="text-[11px] text-destructive">
            {t(`notes.combine.ineligible.${generalProblem.reason}`)}
          </p>
        )}
        {failed && (
          <p className="text-[11px] text-destructive">{t("notes.combine.dialog.failed")}</p>
        )}
        <p className="text-[11px] text-muted-foreground">{t("notes.combine.dialog.confirm")}</p>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("notes.combine.dialog.cancel")}
          </Button>
          <Button data-action="submit-combine" onClick={handleSubmit} disabled={!canSubmit}>
            {isSubmitting ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                {t("notes.combine.dialog.combining")}
              </>
            ) : (
              t("notes.combine.dialog.submit", { count: ids.length })
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
