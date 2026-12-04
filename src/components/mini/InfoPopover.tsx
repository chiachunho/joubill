"use client";

import type { ComponentType, ReactNode } from "react";
import { CircleHelp } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/**
 * A `?` beside a label that opens two or three sentences in a popover, ending in 完整說明, a
 * link to the help-site section that explains the rest (issue #201). For what doesn't fit in a
 * one-line hint; a hint that does is written under the field instead. The link opens in a new
 * tab on the web, since the `?` sits in the middle of an unsaved form.
 */
export function InfoPopover({
  label,
  helpPath,
  HelpAction,
  children,
}: {
  /** What the `?` explains, for its accessible name: 「結算方式的說明」. */
  label: string;
  helpPath: string;
  /** `Platform.HelpAction`, which opens the help site the way each app can. */
  HelpAction: ComponentType<{
    path: string;
    className: string;
    children: ReactNode;
    newTab?: boolean;
  }>;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="-m-1 rounded-full p-1 text-muted-foreground transition-colors hover:text-foreground"
        >
          <CircleHelp className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        collisionPadding={16}
        className="space-y-2 text-xs leading-relaxed"
        aria-label={label}
      >
        {children}
        <HelpAction
          path={helpPath}
          newTab
          className="font-medium text-primary underline-offset-2 hover:underline"
        >
          完整說明
        </HelpAction>
      </PopoverContent>
    </Popover>
  );
}
