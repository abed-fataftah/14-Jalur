"use client";

import { useRef, type ReactNode } from "react";
import { cn } from "cn";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export type ConfirmChoice = {
  readonly label: string;
  readonly variant: "danger" | "secondary";
  readonly onPick: () => void;
};

type ConfirmDialogProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly body: string;
  /** The safe choice, on the left. Focus starts on it. */
  readonly safeLabel: string;
  readonly choices: readonly ConfirmChoice[];
  readonly busy: boolean;
  /** More content under the text, such as a switch. */
  readonly extra?: ReactNode;
};

/**
 * A confirm panel with a safe choice and one or more actions. Focus starts
 * on the safe choice (design.md section 8). A danger choice uses red text,
 * never the red fill.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  safeLabel,
  choices,
  busy,
  extra,
}: ConfirmDialogProps) {
  const safeRef = useRef<HTMLButtonElement>(null);

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        initialFocus={safeRef}
        className={cn(choices.length > 1 && "sm:max-w-xl")}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        {extra}
        <AlertDialogFooter className="sm:flex-wrap">
          <AlertDialogCancel ref={safeRef} disabled={busy}>
            {safeLabel}
          </AlertDialogCancel>
          {choices.map((choice) => (
            <AlertDialogAction
              key={choice.label}
              variant={choice.variant}
              loading={busy}
              className="whitespace-normal"
              onClick={choice.onPick}
            >
              {choice.label}
            </AlertDialogAction>
          ))}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
