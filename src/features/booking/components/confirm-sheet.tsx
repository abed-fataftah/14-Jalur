"use client";

import { useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { ConfirmDialog } from "@/features/games/components/confirm-dialog";
import { useMediaQuery } from "@/lib/use-media-query";

type ConfirmSheetProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly body: string;
  /** The safe choice. Focus starts on it. */
  readonly safeLabel: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  readonly busy: boolean;
  /** danger (the default): red text on the confirm. plain: a swap or another safe change. */
  readonly tone?: "danger" | "plain";
  /** More content under the text, such as a switch. */
  readonly extra?: ReactNode;
};

/**
 * A danger confirm: an alert dialog from 768 wide, a bottom drawer under it
 * (pages/game.md, Leave confirm). The safe choice comes first and takes
 * focus; the danger choice uses red text, never a red fill.
 */
export function ConfirmSheet({
  open,
  onOpenChange,
  title,
  body,
  safeLabel,
  confirmLabel,
  onConfirm,
  busy,
  tone = "danger",
  extra,
}: ConfirmSheetProps) {
  const wide = useMediaQuery("(min-width: 768px)");
  const safeRef = useRef<HTMLButtonElement>(null);

  if (wide) {
    return (
      <ConfirmDialog
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        body={body}
        safeLabel={safeLabel}
        choices={[
          {
            label: confirmLabel,
            variant: tone === "danger" ? "danger" : "secondary",
            onPick: onConfirm,
          },
        ]}
        busy={busy}
        extra={extra}
      />
    );
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle>
      <DrawerContent initialFocus={safeRef}>
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
          <DrawerDescription>{body}</DrawerDescription>
        </DrawerHeader>
        {extra === undefined ? undefined : <div className="px-4">{extra}</div>}
        <DrawerFooter>
          <Button
            type="button"
            variant="secondary"
            ref={safeRef}
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {safeLabel}
          </Button>
          <Button
            type="button"
            variant={tone === "danger" ? "danger" : "default"}
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
