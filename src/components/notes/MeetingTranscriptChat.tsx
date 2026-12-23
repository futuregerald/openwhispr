import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Scissors, Users, X } from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "../ui/popover";
import { cn } from "../lib/utils";
import type { TranscriptSegment } from "../../stores/meetingRecordingStore";
import { isTranscriptSpeakerLocked } from "../../helpers/transcriptSpeakerState";
import SpeakerMorphPill from "./SpeakerMorphPill";
import SpeakerPanel from "./SpeakerPanel";
import SpeakerPicker, { type SpeakerProfileLite } from "./SpeakerPicker";
import { isLikelyEmail } from "../../helpers/emailNames";
import { dividersFor } from "../../helpers/combinedDividers";
import { recordingSideOf, RECORDING_SIDE_LABEL_KEYS } from "../../utils/recordingSpeakerSide";

const BUBBLE_STYLES = {
  mic: {
    align: "justify-start",
    radius: "rounded-bl-sm",
    bg: "bg-primary/60 text-primary-foreground/80",
    cursor: "bg-primary-foreground/60",
  },
  system: {
    align: "justify-end",
    radius: "rounded-br-sm",
    bg: "bg-surface-2/70 border border-border/20 text-foreground/80",
    cursor: "bg-foreground/40",
  },
} as const;

const SPEAKER_COLORS = [
  "text-blue-400",
  "text-green-400",
  "text-purple-400",
  "text-orange-400",
  "text-pink-400",
  "text-cyan-400",
  "text-yellow-400",
  "text-red-400",
];

const SPEAKER_BORDER_COLORS = [
  "border-l-blue-400/50",
  "border-l-green-400/50",
  "border-l-purple-400/50",
  "border-l-orange-400/50",
  "border-l-pink-400/50",
  "border-l-cyan-400/50",
  "border-l-yellow-400/50",
  "border-l-red-400/50",
];

const STICKY_SCROLL_THRESHOLD_PX = 80;

const getSpeakerKey = (segment: TranscriptSegment) => segment.speaker || segment.source;

const getEffectiveSpeakerKey = (
  segment: TranscriptSegment,
  speakerMappings?: Record<string, string>
): string => {
  const mapped = segment.speaker ? speakerMappings?.[segment.speaker] : undefined;
  if (mapped) return `name:${mapped.toLowerCase()}`;
  if (segment.speakerName) return `name:${segment.speakerName.toLowerCase()}`;
  if (segment.speaker) return `id:${segment.speaker}`;
  return `src:${segment.source}`;
};

const getSpeakerNumber = (speakerId: string) => {
  const match = speakerId.match(/speaker_(\d+)/);
  return match ? Number(match[1]) + 1 : 1;
};

function PartialBubble({
  text,
  source,
  speakerLabel,
}: {
  text: string;
  source: "mic" | "system";
  speakerLabel?: string;
}) {
  const s = BUBBLE_STYLES[source];
  return (
    <div
      className={cn("flex", s.align)}
      style={{ animation: "agent-message-in 150ms ease-out both" }}
    >
      <div className="max-w-[80%] flex flex-col">
        {speakerLabel && (
          <div className="mb-0.5 flex items-center gap-1 px-1">
            <span className="text-[11px] font-medium text-muted-foreground/70">{speakerLabel}</span>
          </div>
        )}
        <div
          className={cn(
            "px-3 py-1.5 rounded-lg",
            s.radius,
            s.bg,
            "text-[13px] leading-relaxed italic"
          )}
        >
          {text}
          <span
            className={cn("inline-block w-[2px] h-[13px] align-middle ml-0.5", s.cursor)}
            style={{ animation: "agent-cursor-blink 800ms steps(1) infinite" }}
          />
        </div>
      </div>
    </div>
  );
}

function AddContactButton({
  profile,
  onAttachEmail,
  t,
}: {
  profile: { id: number; display_name: string };
  onAttachEmail: (profileId: number, email: string | null) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");

  const canSave = isLikelyEmail(draft);

  const submit = () => {
    if (!canSave) return;
    onAttachEmail(profile.id, draft.trim().toLowerCase());
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setDraft("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          className={cn(
            "inline-flex items-center mb-0.5 px-1.5 py-0.5 rounded-md text-[11px] outline-none cursor-pointer",
            "border border-dashed border-border/60 dark:border-white/15",
            "text-foreground/50 hover:text-foreground hover:border-border/90 dark:hover:border-white/30",
            "transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-ring"
          )}
        >
          {t("notes.speaker.addContact")}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-3">
        <div className="text-xs font-medium text-foreground truncate mb-2">
          {profile.display_name}
        </div>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder={t("notes.speaker.emailPlaceholder")}
          className={cn(
            "w-full px-2 py-1.5 rounded-md bg-transparent text-xs text-foreground",
            "placeholder:text-foreground/25 outline-none",
            "border border-border/50 focus:border-border/90 transition-colors"
          )}
          autoFocus
          type="email"
        />
        <div className="flex justify-end gap-1 mt-2">
          <button
            onClick={() => setOpen(false)}
            className="px-2 py-1 rounded text-[11px] text-foreground/50 hover:text-foreground hover:bg-foreground/5 transition-colors cursor-pointer"
          >
            {t("notes.speaker.cancel")}
          </button>
          <button
            onClick={submit}
            disabled={!canSave}
            className={cn(
              "px-2 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer",
              "bg-primary text-primary-foreground hover:bg-primary/90",
              "disabled:bg-primary/20 disabled:text-primary-foreground/40 disabled:pointer-events-none"
            )}
          >
            {t("notes.speaker.save")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SpeakerLabel({
  speakerId,
  segment,
  mappedName,
  speakerProfiles,
  participants,
  colorIdx,
  isOriginallyYou,
  onMap,
  onConfirm,
  onDismiss,
  t,
}: {
  speakerId: string;
  segment: TranscriptSegment;
  mappedName?: string;
  speakerProfiles?: SpeakerProfileLite[];
  participants?: Array<{ email: string; displayName: string | null }>;
  colorIdx: number;
  isOriginallyYou: boolean;
  onMap?: (speakerId: string, name: string, email?: string | null, profileId?: number) => void;
  onConfirm?: (speakerId: string, name: string, profileId: number) => void;
  onDismiss?: (speakerId: string) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const [open, setOpen] = useState(false);
  const speakerState =
    segment.speakerLocked || isTranscriptSpeakerLocked(segment)
      ? "locked"
      : segment.speakerStatus ||
        (segment.suggestedName && !mappedName
          ? "suggested"
          : segment.speakerName || mappedName
            ? "confirmed"
            : segment.speakerIsPlaceholder
              ? "provisional"
              : undefined);

  const hasSuggestion = !!segment.suggestedName && !mappedName;

  if (hasSuggestion) {
    return (
      <span className="group inline-flex items-center gap-1 mb-0.5 px-1">
        <span className="text-[11px] font-medium italic text-muted-foreground/60">
          {segment.suggestedName}
        </span>
        <button
          onClick={() =>
            onConfirm?.(speakerId, segment.suggestedName!, segment.suggestedProfileId!)
          }
          className="opacity-0 group-hover:opacity-100 p-0.5 rounded transition-opacity cursor-pointer text-muted-foreground hover:text-emerald-500"
        >
          <Check size={12} />
        </button>
        <button
          onClick={() => onDismiss?.(speakerId)}
          className="opacity-0 group-hover:opacity-100 p-0.5 rounded transition-opacity cursor-pointer text-muted-foreground hover:text-destructive"
        >
          <X size={12} />
        </button>
      </span>
    );
  }

  const displayLabel =
    mappedName ||
    segment.speakerName ||
    (isOriginallyYou
      ? t("notes.speaker.you")
      : t("notes.speaker.label", { n: getSpeakerNumber(speakerId) }));
  const isUnmapped = !mappedName && !segment.speakerName;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className={cn(
            "inline-flex items-center text-[11px] font-medium mb-0.5 px-1.5 py-0.5 rounded-md outline-none cursor-pointer",
            "border border-border/60 dark:border-white/20",
            "hover:bg-foreground/5 hover:border-border/90 dark:hover:border-white/30",
            "transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-ring",
            SPEAKER_COLORS[colorIdx],
            isUnmapped && "border-dashed",
            speakerState === "provisional" && "italic"
          )}
        >
          {displayLabel}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0">
        <SpeakerPicker
          speakerProfiles={speakerProfiles}
          participants={participants}
          onSelectName={(name, email, profileId) => {
            onMap?.(speakerId, name, email, profileId);
            setOpen(false);
          }}
          t={t}
        />
      </PopoverContent>
    </Popover>
  );
}

function SelectCheckbox({
  isSelected,
  onToggle,
  className,
}: {
  isSelected: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      aria-pressed={isSelected}
      className={cn(
        "w-4 h-4 rounded-full border flex items-center justify-center transition-all cursor-pointer",
        isSelected
          ? "border-primary bg-primary text-primary-foreground opacity-100"
          : "border-border/60 bg-background/80 opacity-0 group-hover:opacity-100 hover:border-foreground/50",
        className
      )}
    >
      {isSelected && <Check size={10} strokeWidth={3} />}
    </button>
  );
}

export function SelectionBar({
  count,
  onClear,
  speakerProfiles,
  participants,
  onAssignName,
  t,
}: {
  count: number;
  onClear: () => void;
  speakerProfiles?: SpeakerProfileLite[];
  participants?: Array<{ email: string; displayName: string | null }>;
  onAssignName: (name: string, email?: string | null, profileId?: number) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="flex items-center gap-3 rounded-md border border-border/40 bg-surface-2/95 backdrop-blur px-3 py-1.5 text-xs shadow-lg"
      style={{ animation: "agent-message-in 150ms ease-out both" }}
    >
      <span className="text-foreground/70 tabular-nums">
        {t("notes.speaker.selected", { n: count })}
      </span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button className="inline-flex items-center gap-1 px-2 py-1 rounded text-foreground hover:bg-foreground/10 transition-colors cursor-pointer">
            <Users size={12} />
            {t("notes.speaker.assignTo")}
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-0">
          <SpeakerPicker
            speakerProfiles={speakerProfiles}
            participants={participants}
            onSelectName={(name, email, profileId) => {
              onAssignName(name, email, profileId);
              setOpen(false);
            }}
            t={t}
          />
        </PopoverContent>
      </Popover>
      <button
        onClick={onClear}
        className="px-2 py-1 rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground transition-colors cursor-pointer"
      >
        {t("notes.speaker.deselectAll")}
      </button>
    </div>
  );
}

interface MeetingTranscriptChatProps {
  noteId: number;
  segments: TranscriptSegment[];
  micPartial?: string;
  systemPartial?: string;
  speakerMappings?: Record<string, string>;
  speakerProfiles?: SpeakerProfileLite[];
  participants?: Array<{ email: string; displayName: string | null }>;
  selectedSegmentIds?: Set<string>;
  isRecording?: boolean;
  isDiarizing?: boolean;
  sessionDiarizationEnabled?: boolean;
  sessionExpectedCount?: number;
  userTouchedStepper?: boolean;
  onSetSessionDiarizationEnabled?: (enabled: boolean) => void;
  onSetSessionExpectedCount?: (count: number) => void;
  onMergeSpeakers: (
    primaryId: string,
    targetIds: string[],
    primaryName: string
  ) => void | Promise<void>;
  transcriptOriginSource?: string | null;
  onMapSpeaker: (
    speakerId: string,
    displayName: string,
    email?: string | null,
    profileId?: number
  ) => void;
  onConfirmSuggestion?: (speakerId: string, suggestedName: string, profileId: number) => void;
  onDismissSuggestion?: (speakerId: string) => void;
  onAttachSpeakerEmail?: (profileId: number, email: string | null) => void;
  onToggleSelect?: (segmentId: string) => void;
  onSplitAtLine?: (lineIndex: number) => void;
  splitEarliestIndex?: number;
  splitHintVisible?: boolean;
  combinedSources?: Array<{ id: number; title?: string | null; ordinal?: number | null }>;
  transcriptOriginMs?: number | null;
}

export function MeetingTranscriptChat({
  noteId,
  segments,
  micPartial,
  systemPartial,
  speakerMappings,
  speakerProfiles,
  participants,
  selectedSegmentIds,
  isRecording,
  isDiarizing,
  sessionDiarizationEnabled = true,
  sessionExpectedCount = 2,
  userTouchedStepper = false,
  onSetSessionDiarizationEnabled,
  onSetSessionExpectedCount,
  onMergeSpeakers,
  transcriptOriginSource,
  onMapSpeaker,
  onConfirmSuggestion,
  onDismissSuggestion,
  onAttachSpeakerEmail,
  onToggleSelect,
  onSplitAtLine,
  splitEarliestIndex,
  splitHintVisible = false,
  combinedSources,
  transcriptOriginMs = null,
}: MeetingTranscriptChatProps) {
  const { t } = useTranslation();
  const callDividers = useMemo(() => {
    const byIndex = new Map<number, string>();
    if (isRecording || !combinedSources?.length) return byIndex;
    for (const divider of dividersFor(segments, combinedSources, transcriptOriginMs)) {
      const time =
        divider.startedAtMs == null
          ? ""
          : new Date(divider.startedAtMs).toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            });
      byIndex.set(
        divider.index,
        t("notes.combine.divider", { k: divider.k, title: divider.title, time })
      );
    }
    return byIndex;
  }, [combinedSources, isRecording, segments, t, transcriptOriginMs]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const shouldStickToBottomRef = useRef(true);
  const [showSpeakerPanel, setShowSpeakerPanel] = useState(false);
  const [activeSpeakerFilter, setActiveSpeakerFilter] = useState<string | null>(null);

  const speakerCount = useMemo(() => {
    const speakers = new Set(segments?.filter((s) => s.speaker).map((s) => s.speaker));
    return speakers.size;
  }, [segments]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const updateStickyScroll = () => {
      shouldStickToBottomRef.current =
        el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_SCROLL_THRESHOLD_PX;
    };

    updateStickyScroll();
    el.addEventListener("scroll", updateStickyScroll);
    return () => el.removeEventListener("scroll", updateStickyScroll);
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !shouldStickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [segments, micPartial, systemPartial]);

  const hasContent = segments.length > 0 || micPartial || systemPartial;

  const colorByKey = useMemo(() => {
    const map = new Map<string, number>();
    let nextIdx = 0;
    for (const segment of segments) {
      if (segment.source === "mic" && !segment.speaker) continue;
      if (segment.speaker === "you") continue;
      const key = getEffectiveSpeakerKey(segment, speakerMappings);
      if (!map.has(key)) {
        map.set(key, nextIdx % SPEAKER_COLORS.length);
        nextIdx += 1;
      }
    }
    return map;
  }, [segments, speakerMappings]);

  if (!hasContent) {
    return (
      <div className="h-full flex items-center justify-center px-5">
        <p className="text-xs text-muted-foreground/40 select-none">
          {t("notes.editor.conversationWillAppear")}
        </p>
      </div>
    );
  }

  const isSelfSide = (segment: TranscriptSegment): boolean => {
    const mapped = segment.speaker ? speakerMappings?.[segment.speaker] : undefined;
    if (mapped) return mapped.trim().toLowerCase() === t("notes.speaker.you").toLowerCase();
    if (segment.speaker === "you") return true;
    if (segment.speakerName) return false;
    return segment.source === "mic";
  };

  return (
    <div className="h-full relative">
      {!isRecording && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-10">
          <SpeakerMorphPill
            noteId={noteId}
            isDiarizing={!!isDiarizing}
            speakerCount={speakerCount}
            showPanel={showSpeakerPanel}
            onTogglePanel={() => setShowSpeakerPanel((prev) => !prev)}
          />
        </div>
      )}
      <div
        ref={scrollRef}
        className={cn(
          "h-full overflow-y-auto px-4 pt-3 flex flex-col gap-1.5 agent-chat-scroll",
          "pb-[calc(var(--note-bottom-bar-height,5rem)+1rem)]"
        )}
      >
        {segments.map((segment, i) => {
          const side = recordingSideOf(segment);
          const selfSide = isRecording ? side === "you" : isSelfSide(segment);
          const prevSegment = i > 0 ? segments[i - 1] : null;
          const sameSpeaker = prevSegment
            ? isRecording
              ? recordingSideOf(prevSegment) === side
              : getSpeakerKey(prevSegment) === getSpeakerKey(segment)
            : false;

          const hasSpeaker = !!segment.speaker;
          const isOriginallyYou = segment.speaker === "you";
          const isSystemSpeaker = !isRecording && hasSpeaker && !selfSide;
          const effectiveKey = getEffectiveSpeakerKey(segment, speakerMappings);
          const colorIdx = isSystemSpeaker ? (colorByKey.get(effectiveKey) ?? 0) : 0;
          const isSelected = selectedSegmentIds?.has(segment.id) ?? false;
          const selectable = !!onToggleSelect;

          const activeName = speakerMappings?.[segment.speaker!] || segment.speakerName;
          const matchedProfile =
            activeName && speakerProfiles
              ? speakerProfiles.find((p) => p.id != null && p.display_name === activeName)
              : undefined;
          const canAddContact =
            !!matchedProfile &&
            matchedProfile.id != null &&
            !matchedProfile.email &&
            !!onAttachSpeakerEmail;

          const labelElement = isRecording ? (
            <span className="mb-0.5 px-1 text-[11px] font-medium text-muted-foreground/70">
              {t(RECORDING_SIDE_LABEL_KEYS[side])}
            </span>
          ) : (
            hasSpeaker && (
              <div className="flex items-center gap-1">
                <SpeakerLabel
                  speakerId={segment.speaker!}
                  segment={segment}
                  mappedName={speakerMappings?.[segment.speaker!]}
                  speakerProfiles={speakerProfiles}
                  participants={participants}
                  colorIdx={colorIdx}
                  isOriginallyYou={isOriginallyYou}
                  onMap={onMapSpeaker}
                  onConfirm={onConfirmSuggestion}
                  onDismiss={onDismissSuggestion}
                  t={t}
                />
                {canAddContact && matchedProfile && matchedProfile.id != null && (
                  <AddContactButton
                    profile={{ id: matchedProfile.id, display_name: matchedProfile.display_name }}
                    onAttachEmail={onAttachSpeakerEmail!}
                    t={t}
                  />
                )}
              </div>
            )
          );

          const isFilteredOut =
            !isRecording && activeSpeakerFilter != null && segment.speaker !== activeSpeakerFilter;

          const divider = callDividers.get(i);
          return (
            <Fragment key={segment.id}>
              {divider && (
                <div
                  data-combined-divider={i}
                  className="flex items-center gap-2 my-2 text-[11px] text-muted-foreground/70"
                >
                  <span className="h-px flex-1 bg-border/40" />
                  <span className="shrink-0">{divider}</span>
                  <span className="h-px flex-1 bg-border/40" />
                </div>
              )}
              <div
                className={cn(
                  "group flex flex-col transition-opacity",
                  selfSide ? "items-start" : "items-end",
                  !sameSpeaker && i > 0 && "mt-2",
                  selectable && (selfSide ? "pl-6" : "pr-6"),
                  isFilteredOut && "opacity-20"
                )}
                style={{ animation: "agent-message-in 200ms ease-out both" }}
              >
                {labelElement && !sameSpeaker && labelElement}
                {labelElement && sameSpeaker && (
                  <div
                    className={cn(
                      "grid grid-rows-[0fr] opacity-0 pointer-events-none transition-[grid-template-rows,opacity] duration-150 ease-out",
                      "group-hover:grid-rows-[1fr] group-hover:opacity-100 group-hover:pointer-events-auto"
                    )}
                  >
                    <div className="overflow-hidden">{labelElement}</div>
                  </div>
                )}
                <div className="relative max-w-[80%]">
                  <div
                    className={cn(
                      "px-3 py-1.5 cursor-default transition-colors",
                      "text-[13px] leading-relaxed",
                      selfSide
                        ? cn(
                            "bg-primary/90 text-primary-foreground",
                            sameSpeaker ? "rounded-lg rounded-tl-sm" : "rounded-lg rounded-bl-sm"
                          )
                        : cn(
                            "bg-surface-2 border border-border/30 text-foreground",
                            sameSpeaker ? "rounded-lg rounded-tr-sm" : "rounded-lg rounded-br-sm",
                            isSystemSpeaker && cn("border-l-2", SPEAKER_BORDER_COLORS[colorIdx])
                          ),
                      isSelected && "ring-2 ring-primary/60"
                    )}
                  >
                    {segment.text}
                  </div>
                  {onSplitAtLine && !isRecording && i !== splitEarliestIndex && (
                    <button
                      type="button"
                      onClick={() => onSplitAtLine(i)}
                      aria-label={t("notes.splitAtLine.splitHere")}
                      title={t("notes.splitAtLine.splitHere")}
                      className={cn(
                        "absolute top-1.5 flex size-5 items-center justify-center rounded-md",
                        "text-muted-foreground transition-opacity duration-150",
                        splitHintVisible ? "opacity-40" : "opacity-0",
                        "hover:bg-foreground/8 hover:text-foreground",
                        "group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
                        "outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                        selfSide ? "-right-7" : "-left-7"
                      )}
                    >
                      <Scissors size={12} aria-hidden="true" />
                    </button>
                  )}
                  {selectable && (
                    <SelectCheckbox
                      isSelected={isSelected}
                      onToggle={() => onToggleSelect?.(segment.id)}
                      className={cn("absolute top-1.5", selfSide ? "-left-6" : "-right-6")}
                    />
                  )}
                </div>
              </div>
            </Fragment>
          );
        })}

        {[
          {
            text: micPartial,
            source: "mic" as const,
            speakerLabel: t(RECORDING_SIDE_LABEL_KEYS.you),
          },
          {
            text: systemPartial,
            source: "system" as const,
            speakerLabel: t(RECORDING_SIDE_LABEL_KEYS.them),
          },
        ].map(
          ({ text, source, speakerLabel }) =>
            text && (
              <PartialBubble key={source} text={text} source={source} speakerLabel={speakerLabel} />
            )
        )}
      </div>
      {showSpeakerPanel && !isRecording && (
        <div className="absolute top-11 left-2 right-2 z-20">
          <SpeakerPanel
            noteId={noteId}
            segments={segments}
            onFilterSpeaker={setActiveSpeakerFilter}
            activeSpeakerFilter={activeSpeakerFilter}
            onMapSpeaker={onMapSpeaker}
            onMergeSpeakers={onMergeSpeakers}
            isRecording={isRecording}
            transcriptOriginSource={transcriptOriginSource}
          />
        </div>
      )}
    </div>
  );
}
