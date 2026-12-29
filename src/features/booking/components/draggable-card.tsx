"use client";

import {
  useEffect,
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
import {
  edgeScroll,
  liftsAt,
  type DropPlace,
  type Point,
} from "@/lib/pitch/drag";

/** Frames a card rests at the edge before the page scrolls, so passing by does nothing. */
const EDGE_REST = 15;

type Size = { readonly width: number; readonly height: number };

type Press = {
  readonly start: Point;
  /** Where the pointer holds the card, from its top left corner. */
  readonly offset: Point;
  /** The card in the page: where it glides back to, wherever the page scrolled. */
  readonly card: Element;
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
  /** The place a card centre at this point would drop on: a spot, or the waitlist. */
  readonly findTarget: (centre: Point) => DropPlace | undefined;
  /** A place's centre on the screen, for the drop spring. */
  readonly targetCentre: (place: DropPlace) => Point | undefined;
  /** The next place the player may drop on, for the arrow keys. */
  readonly stepFrom: (
    place: DropPlace | undefined,
    direction: "next" | "previous",
  ) => DropPlace | undefined;
  /** The gesture began: a lift or a keyboard pick up. */
  readonly onStart: () => void;
  /** The place under the card while it is held, or undefined. */
  readonly onAim: (place: DropPlace | undefined) => void;
  readonly onDrop: (place: DropPlace) => void;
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
 * does not scroll by touch while it is held, but it does scroll when the card
 * rests near the top or bottom edge. On release it springs into the spot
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
  const pointerAt = useRef<Point>({ x: 0, y: 0 });
  const frame = useRef<number | undefined>(undefined);
  const [ghostSize, setGhostSize] = useState<Size | undefined>(undefined);
  const [keyboardAim, setKeyboardAim] = useState<
    { readonly place: DropPlace | undefined } | undefined
  >(undefined);

  const centreAt = (pointer: Point, held: Press): Point => ({
    x: pointer.x - held.offset.x + held.size.width / 2,
    y: pointer.y - held.offset.y + held.size.height / 2,
  });

  const stopScroll = () => {
    if (frame.current !== undefined) {
      cancelAnimationFrame(frame.current);
      frame.current = undefined;
    }
  };
  useEffect(() => stopScroll, []);

  /** Scrolls the page while the card is held at the top or bottom edge. */
  const watchEdge = (held: Press, rested: number) => {
    const step = edgeScroll(pointerAt.current.y, window.innerHeight);
    if (step !== 0 && rested >= EDGE_REST) {
      window.scrollBy(0, step);
      onAim(findTarget(centreAt(pointerAt.current, held)));
    }
    frame.current = requestAnimationFrame(() =>
      watchEdge(held, step === 0 ? 0 : rested + 1),
    );
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    press.current = {
      start: { x: event.clientX, y: event.clientY },
      offset: { x: event.clientX - rect.left, y: event.clientY - rect.top },
      card: event.currentTarget,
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
    pointerAt.current = pointer;
    if (!lifted.current) {
      if (!liftsAt(held.start, pointer)) {
        return;
      }
      lifted.current = true;
      setGhostSize(held.size);
      onStart();
      watchEdge(held, 0);
    }
    x.set(pointer.x - held.offset.x);
    y.set(pointer.y - held.offset.y);
    onAim(findTarget(centreAt(pointer, held)));
  };

  const finish = (target: DropPlace | undefined, held: Press) => {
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
    const home = held.card.getBoundingClientRect();
    const back = tokenTween("--dur-slow-1", "--ease-expr-standard");
    void Promise.all([
      animate(x, home.left, back),
      animate(y, home.top, back),
    ]).then(() => {
      setGhostSize(undefined);
      onDropOutside();
    });
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    stopScroll();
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
    stopScroll();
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
        setKeyboardAim({ place: first });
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
      const next = stepFrom(keyboardAim.place, step);
      setKeyboardAim({ place: next });
      onAim(next);
      return;
    }
    if (pick) {
      event.preventDefault();
      const target = keyboardAim.place;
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
