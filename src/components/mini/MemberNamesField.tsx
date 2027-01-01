"use client";

import { Plus, X } from "lucide-react";
import { useRef } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * The people to add with a new group: a chip for each name, and one input that stays focused so
 * the next name can be typed right after Enter. The form owns the state, because a name still in
 * the input when it is submitted counts too. Parsing is `addMemberNames` (`src/lib/placeholder.ts`).
 */
export function MemberNamesField({
  names,
  draft,
  error,
  disabled,
  onDraftChange,
  onAdd,
  onRemove,
}: {
  names: string[];
  draft: string;
  error: string | null;
  disabled: boolean;
  onDraftChange: (draft: string) => void;
  /** Move the draft into the list. */
  onAdd: () => void;
  onRemove: (name: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-2">
      <ul className="flex flex-wrap gap-2">
        <li className="inline-flex h-8 items-center rounded-full bg-secondary px-3 text-sm text-muted-foreground">
          你
        </li>
        {names.map((name) => (
          <li
            key={name}
            className="inline-flex h-8 max-w-full items-center gap-1 rounded-full bg-primary/10 pr-1 pl-3 text-sm text-primary"
          >
            <span className="truncate">{name}</span>
            <button
              type="button"
              aria-label={`移除 ${name}`}
              disabled={disabled}
              onClick={() => onRemove(name)}
              className="shrink-0 rounded-full p-1.5 transition-colors hover:bg-primary/10"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </li>
        ))}
      </ul>

      <div className="flex gap-2">
        <Input
          ref={input}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            // The Enter that picks a Chinese candidate isn't the end of the name. Safari reports
            // it after the composition has ended, and only its key code (229) tells them apart.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            // Never submits the form: Enter here means "next person".
            e.preventDefault();
            onAdd();
          }}
          onPaste={(e) => {
            // A one-line input drops line breaks, which would run a pasted list into one name.
            const text = e.clipboardData.getData("text").trim();
            if (!/[\r\n]/.test(text)) return;
            e.preventDefault();
            // Replaces the selection, or goes in at the caret, as the browser's own paste does.
            const start = e.currentTarget.selectionStart ?? draft.length;
            const end = e.currentTarget.selectionEnd ?? draft.length;
            onDraftChange(
              draft.slice(0, start) + text.replace(/[\r\n]+/g, "、") + draft.slice(end),
            );
          }}
          placeholder="名字"
          aria-label="成員名字"
          aria-invalid={error !== null}
          enterKeyHint="next"
          disabled={disabled}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="加入名單"
          disabled={disabled || !draft.trim()}
          onClick={() => {
            onAdd();
            input.current?.focus();
          }}
          className="shrink-0"
        >
          <Plus />
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
