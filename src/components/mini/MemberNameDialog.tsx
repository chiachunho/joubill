"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PLACEHOLDER_NAME_MAX } from "@/lib/placeholder";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  initialName?: string;
  confirmLabel: string;
  /** The field's placeholder and accessible name; 名字 for a member, 群組名稱 for a group. */
  fieldLabel?: string;
  maxLength?: number;
  /** Resolve to an error message to show, or null on success. */
  onSubmit: (name: string) => Promise<string | null>;
};

/** Name entry: a member who has no account (add / rename), or a web group's name. */
export function MemberNameDialog({
  open,
  onOpenChange,
  title,
  description,
  initialName = "",
  confirmLabel,
  fieldLabel = "名字",
  maxLength = PLACEHOLDER_NAME_MAX,
  onSubmit,
}: Props) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Start from the initial name each time the dialog opens. Adjusted while rendering rather
  // than in an effect, so there is no frame with the previous text.
  const [seen, setSeen] = useState({ open, initialName });
  if (seen.open !== open || seen.initialName !== initialName) {
    setSeen({ open, initialName });
    if (open) {
      setName(initialName);
      setError(null);
    }
  }

  async function submit() {
    if (loading || !name.trim()) return;
    setLoading(true);
    setError(null);
    const message = await onSubmit(name).catch(() => "儲存失敗，請再試一次");
    setLoading(false);
    if (message) setError(message);
  }

  return (
    <Dialog open={open} onOpenChange={loading ? undefined : onOpenChange}>
      <DialogContent className="max-w-sm rounded-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={maxLength}
            placeholder={fieldLabel}
            aria-label={fieldLabel}
            autoFocus
            disabled={loading}
          />
          {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter className="flex-row gap-2">
          <Button
            variant="outline"
            className="flex-1 rounded-lg"
            onClick={() => onOpenChange(false)}
            disabled={loading}
          >
            取消
          </Button>
          <Button
            loading={loading}
            className="flex-1 rounded-lg"
            onClick={submit}
            disabled={loading || !name.trim()}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
