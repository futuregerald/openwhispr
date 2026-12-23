import { useEffect, useState } from "react";
import type { CombinedSourcesInfo, NoteItem } from "../types/electron";

export function useCombinedSources(
  note: Pick<NoteItem, "id" | "transcript_origin_source" | "updated_at" | "transcript">
): CombinedSourcesInfo | null {
  const [info, setInfo] = useState<{ noteId: number; value: CombinedSourcesInfo } | null>(null);
  const isCombined = note.transcript_origin_source === "combined";

  useEffect(() => {
    if (!isCombined || !window.electronAPI?.getCombinedSources) return;
    let cancelled = false;
    window.electronAPI.getCombinedSources(note.id).then((result) => {
      if (!cancelled && result?.success) setInfo({ noteId: note.id, value: result });
    });
    return () => {
      cancelled = true;
    };
  }, [isCombined, note.id, note.updated_at, note.transcript]);

  return isCombined && info?.noteId === note.id ? info.value : null;
}
