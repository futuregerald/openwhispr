import { useTranslation } from "react-i18next";
import { Layers } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import type { CombinedSourcesInfo } from "../../types/electron";

interface CombinedNoteChipProps {
  info: CombinedSourcesInfo;
  onSeparate?: (noteId: number) => void;
}

export default function CombinedNoteChip({ info, onSeparate }: CombinedNoteChipProps) {
  const { t } = useTranslation();
  const sources = info.sources ?? [];
  if (sources.length === 0 || info.noteId == null) return null;
  const blocked = info.separateBlocked === "split" || !info.canSeparate;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          data-action="combined-chip"
          className="shrink-0 h-6 flex items-center gap-1 px-1.5 rounded-md bg-foreground/4 dark:bg-white/5 text-foreground/50 dark:text-foreground/40 hover:text-foreground/70 hover:bg-foreground/8 transition-colors duration-150 text-[11px]"
        >
          <Layers size={11} />
          {t("notes.combine.header.combinedFrom", { count: sources.length })}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={4} className="min-w-48 max-w-72">
        <DropdownMenuLabel className="text-[11px] text-muted-foreground">
          {t("notes.combine.header.sources")}
        </DropdownMenuLabel>
        {sources.map((source) => (
          <DropdownMenuItem
            key={source.id}
            disabled
            className="text-xs px-2.5 py-1 data-[disabled]:opacity-80"
          >
            <span className="truncate">
              {t("notes.combine.contentHeading", {
                k: source.ordinal ?? sources.indexOf(source) + 1,
                title: source.title || t("notes.list.untitled"),
              })}
            </span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-action="separate-combined"
          disabled={blocked}
          title={blocked ? t("notes.combine.header.separateSplit") : undefined}
          onClick={() => !blocked && onSeparate?.(info.noteId as number)}
          className="text-xs px-2.5 py-1.5"
        >
          {t("notes.combine.header.separate")}
        </DropdownMenuItem>
        {blocked && (
          <p className="px-2.5 pb-1.5 text-[11px] text-muted-foreground">
            {t("notes.combine.header.separateSplit")}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
