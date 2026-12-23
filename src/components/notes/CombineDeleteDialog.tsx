import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Button } from "../ui/button";
import type { CombineDeleteOption } from "../../types/electron";

export interface CombineDeleteRequest {
  noteId: number;
  count: number;
  options: CombineDeleteOption[];
  defaultOption: CombineDeleteOption;
}

interface CombineDeleteDialogProps {
  request: CombineDeleteRequest | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (noteId: number, originals: CombineDeleteOption) => void;
}

export default function CombineDeleteDialog({
  request,
  onOpenChange,
  onConfirm,
}: CombineDeleteDialogProps) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<CombineDeleteOption>("restore");

  useEffect(() => {
    if (request) setChoice(request.defaultOption);
  }, [request]);

  const labelOf = (option: CombineDeleteOption) =>
    option === "restore"
      ? t("notes.combine.delete.restore")
      : option === "keep"
        ? t("notes.combine.delete.keepHidden")
        : t("notes.combine.delete.alsoDelete", { count: request?.count ?? 0 });

  return (
    <Dialog open={request != null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-96 p-6 gap-4" data-dialog="combine-delete">
        <DialogHeader>
          <DialogTitle>{t("notes.combine.delete.title")}</DialogTitle>
          <p className="text-xs text-muted-foreground">
            {t("notes.combine.delete.description", { count: request?.count ?? 0 })}
          </p>
        </DialogHeader>
        <fieldset className="space-y-2">
          {(request?.options ?? []).map((option) => (
            <label key={option} className="flex items-center gap-2 text-xs">
              <input
                type="radio"
                name="combine-delete"
                data-delete-option={option}
                checked={choice === option}
                onChange={() => setChoice(option)}
              />
              {labelOf(option)}
            </label>
          ))}
        </fieldset>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("notes.combine.delete.cancel")}
          </Button>
          <Button
            variant="destructive"
            data-action="confirm-combined-delete"
            onClick={() => request && onConfirm(request.noteId, choice)}
          >
            {t("notes.combine.delete.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
