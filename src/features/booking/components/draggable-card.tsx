"use client";

import {
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
} from "motion/react";
import { cn } from "cn";
import { DROP_SPRING, tokenTween } from "@/lib/motion-tokens";
import { liftsAt, type Point } from "@/lib/pitch/drag";

type Size = { readonly width: number; readonly height: number };

type Press = {
  readonly start: Point;
  /** Where the pointer holds the card, from its top left corner. */
  readonly offset: Point;
  readonly origin: Point;
  readonly size: Size;
};

type DraggableCardProps = {
  /** The card as it is drawn in place. */
  readonly children: ReactNode;
  /** The lifted card that follows the pointer. */
  readonly ghost: ReactNode;
  /** The id of the hint that says how to drag or pick up the card. */
  readonly describedBy: string;
  readonly disabled: boolean;
  /** The spot a card centre at this point would drop on. */
  readonly findTarget: (centre: Point) => number | undefined;
  /** A spot's centre on the screen, for the drop spring. */
  readonly targetCentre: (slotNo: number) => Point | undefined;
  /** The next spot the player may take from a slot, for the arrow keys. */
  readonly stepFrom: (
    slotNo: number | undefined,
    direction: "next" | "previous",
  ) => number | undefined;
  /** The gesture began: a lift or a keyboard pick up. */
  readonly onStart: () => void;
  /** The spot under the card while it is held, or undefined. */
  readonly onAim: (slotNo: number | undefined) => void;
  readonly onDrop: (slotNo: number) => void;
  readonly onDropOutside: () => void;
  /** Escape, or focus left the card while it was picked up. */
  readonly onCancel: () => void;
  /** A tap or click with no drag. */
  readonly onTap: (() => void) | undefined;
  readonly className?: string;
};

/**
 * Your card, made to drag (spec 0006, AC-18; pages/game.md, Motion). The
 * card lifts after 6 px of movement, a copy follows the pointer and the page
 * does not scroll while it is held. On release it springs into the spot
 * under it, or glides back. By keyboard: Space or Enter picks it up, the
 * arrow keys step through the spots you may take, Space or Enter drops and
 * Escape cancels. Its name comes from the card inside, which starts with the
 * words the card shows (WCAG 2.5.3).
 */
export function DraggableCard({
  children,
  ghost,
  describedBy,
  disabled,
  findTarget,
  targetCentre,
  stepFrom,
  onStart,
  onAim,
  onDrop,
  onDropOutside,
  onCancel,
  onTap,
  className,
}: DraggableCardProps) {
  const reduceMotion = useReducedMotion() === true;
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const press = useRef<Press | undefined>(undefined);
  const lifted = useRef(false);
  const skipClick = useRef(false);
  const [ghostSize, setGhostSize] = useState<Size | undefined>(undefined);
  const [keyboardAim, setKeyboardAim] = useState<
    { readonly slotNo: number | undefined } | undefined
  >(undefined);

  const centreAt = (pointer: Point, held: Press): Point => ({
    x: pointer.x - held.offset.x + held.size.width / 2,
    y: pointer.y - held.offset.y + held.size.height / 2,
  });

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    press.current = {
      start: { x: event.clientX, y: event.clientY },
      offset: { x: event.clientX - rect.left, y: event.clientY - rect.top },
      origin: { x: rect.left, y: rect.top },
      size: { width: rect.width, height: rect.height },
    };
    lifted.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const held = press.current;
    if (held === undefined) {
      return;
    }
    const pointer = { x: event.clientX, y: event.clientY };
    if (!lifted.current) {
      if (!liftsAt(held.start, pointer)) {
        return;
      }
      lifted.current = true;
      setGhostSize(held.size);
      onStart();
    }
    x.set(pointer.x - held.offset.x);
    y.set(pointer.y - held.offset.y);
    onAim(findTarget(centreAt(pointer, held)));
  };

  const finish = (target: number | undefined, held: Press) => {
    const destination = target === undefined ? undefined : targetCentre(target);
    if (target !== undefined && destination !== undefined) {
      const spring = reduceMotion ? { duration: 0 } : DROP_SPRING;
      void Promise.all([
        animate(x, destination.x - held.size.width / 2, spring),
        animate(y, destination.y - held.size.height / 2, spring),
      ]).then(() => {
        setGhostSize(undefined);
        onDrop(target);
      });
      return;
    }
    const back = tokenTween("--dur-slow-1", "--ease-expr-standard");
    void Promise.all([
      animate(x, held.origin.x, back),
      animate(y, held.origin.y, back),
    ]).then(() => {
      setGhostSize(undefined);
      onDropOutside();
    });
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const held = press.current;
    press.current = undefined;
    if (held === undefined || !lifted.current) {
      return;
    }
    lifted.current = false;
    skipClick.current = true;
    onAim(undefined);
    finish(
      findTarget(centreAt({ x: event.clientX, y: event.clientY }, held)),
      held,
    );
  };

  const onPointerCancel = () => {
    const held = press.current;
    press.current = undefined;
    if (held !== undefined && lifted.current) {
      lifted.current = false;
      onAim(undefined);
      finish(undefined, held);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) {
      return;
    }
    const pick = event.key === " " || event.key === "Enter";
    if (keyboardAim === undefined) {
      if (pick) {
        event.preventDefault();
        const first = stepFrom(undefined, "next");
        setKeyboardAim({ slotNo: first });
        onStart();
        onAim(first);
      }
      return;
    }
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? "next"
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? "previous"
          : undefined;
    if (step !== undefined) {
      event.preventDefault();
      const next = stepFrom(keyboardAim.slotNo, step);
      setKeyboardAim({ slotNo: next });
      onAim(next);
      return;
    }
    if (pick) {
      event.preventDefault();
      const target = keyboardAim.slotNo;
      setKeyboardAim(undefined);
      onAim(undefined);
      if (target !== undefined) {
        onDrop(target);
      } else {
        onCancel();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setKeyboardAim(undefined);
      onAim(undefined);
      onCancel();
    }
  };

  const onBlur = () => {
    if (keyboardAim !== undefined) {
      setKeyboardAim(undefined);
      onAim(undefined);
      onCancel();
    }
  };

  const onClick = () => {
    if (skipClick.current) {
      skipClick.current = false;
      return;
    }
    if (keyboardAim === undefined) {
      onTap?.();
    }
  };

  if (disabled) {
    return <span className={className}>{children}</span>;
  }

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        aria-describedby={describedBy}
        aria-pressed={keyboardAim !== undefined}
        data-testid="your-card"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onClick={onClick}
        className={cn(
          "flex cursor-grab touch-none rounded-sm select-none",
          keyboardAim !== undefined && "drop-shadow-(--j-shadow-lift)",
          ghostSize !== undefined && "opacity-35",
          className,
        )}
      >
        {children}
      </div>
      {ghostSize === undefined
        ? undefined
        : createPortal(
            <motion.div
              aria-hidden="true"
              className="pointer-events-none fixed top-0 left-0 z-(--j-z-card-lifted) flex items-center justify-center"
              style={{
                x,
                y,
                width: ghostSize.width,
                height: ghostSize.height,
                rotate: reduceMotion ? 0 : -4,
              }}
            >
              {ghost}
            </motion.div>,
            document.body,
          )}
    </>
  );
}
