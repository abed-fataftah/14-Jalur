import type { SpotRole } from "./types";

/** A point on the screen, in CSS pixels. */
export type Point = { readonly x: number; readonly y: number };

/** An open spot's centre on the screen, read from its rendered button. */
export type SpotCentre = { readonly slotNo: number; readonly centre: Point };

/** Where your card can land: a slot, or the waitlist panel (spec 0010, AC-27). */
export type DropPlace = number | "waitlist";

/** How close the card's centre must be to a spot's centre to drop on it (pages/game.md). */
export const DROP_RADIUS = 46;

/** How far the pointer moves while down before the card lifts (pages/game.md). */
export const LIFT_DISTANCE = 6;

/** How near the top or bottom edge a held card starts to scroll the page. */
const SCROLL_EDGE = 96;
/** The most the page scrolls in one frame. */
const SCROLL_STEP = 14;

/**
 * How far the page scrolls this frame while a card is held near the top
 * (negative) or bottom edge, faster the nearer it is, so a drag reaches a
 * spot or the waitlist that is off the screen. 0 away from the edges. Pure.
 */
export function edgeScroll(pointerY: number, viewHeight: number): number {
  const above = SCROLL_EDGE - pointerY;
  const below = pointerY - (viewHeight - SCROLL_EDGE);
  const near = Math.min(1, Math.max(above, below, 0) / SCROLL_EDGE);
  const step = Math.ceil(near * SCROLL_STEP);
  return step === 0 ? 0 : above > below ? -step : step;
}

/** True once the pointer has moved far enough from where it went down to lift the card. Pure. */
export function liftsAt(start: Point, now: Point): boolean {
  return Math.hypot(now.x - start.x, now.y - start.y) >= LIFT_DISTANCE;
}

/**
 * The spot a card dropped at this centre lands on: the one whose centre is
 * nearest, within the radius, else undefined (spec 0006, AC-18). Spot
 * centres come from the rendered buttons, so it works on the tilted pitch.
 * Pure.
 */
export function dropTarget(
  cardCentre: Point,
  spotCentres: readonly SpotCentre[],
  radius: number = DROP_RADIUS,
): number | undefined {
  const nearest = spotCentres.reduce<
    { readonly slotNo: number; readonly distance: number } | undefined
  >((best, spot) => {
    const distance = Math.hypot(
      spot.centre.x - cardCentre.x,
      spot.centre.y - cardCentre.y,
    );
    if (distance > radius) {
      return best;
    }
    return best === undefined ||
      distance < best.distance ||
      (distance === best.distance && spot.slotNo < best.slotNo)
      ? { slotNo: spot.slotNo, distance }
      : best;
  }, undefined);
  return nearest?.slotNo;
}

/**
 * The next spot the player may take in slot order, stepping forward or back
 * from a slot and wrapping at the ends (AC-18, the keyboard path). With no
 * starting slot, forward gives the first and back the last. Undefined when
 * the player may take none. Pure.
 */
export function keyboardSteps(
  slots: readonly number[],
  fromSlot: number | undefined,
  direction: "next" | "previous",
  mayTake: (slotNo: number) => boolean,
): number | undefined {
  const allowed = slots.filter(mayTake).toSorted((a, b) => a - b);
  if (allowed.length === 0) {
    return undefined;
  }
  if (fromSlot === undefined) {
    return direction === "next" ? allowed[0] : allowed.at(-1);
  }
  return direction === "next"
    ? (allowed.find((slot) => slot > fromSlot) ?? allowed[0])
    : (allowed.findLast((slot) => slot < fromSlot) ?? allowed.at(-1));
}

/**
 * The next place for the keyboard path: the spots in slot order, then the
 * waitlist panel as the last stop when the player may join (spec 0010,
 * Screens). Pure.
 */
export function dropSteps(
  slots: readonly number[],
  waitlistOpen: boolean,
  from: DropPlace | undefined,
  direction: "next" | "previous",
): DropPlace | undefined {
  // The panel sorts after every slot.
  const last = Number.POSITIVE_INFINITY;
  const next = keyboardSteps(
    waitlistOpen ? [...slots, last] : slots,
    from === "waitlist" ? last : from,
    direction,
    () => true,
  );
  return next === last ? "waitlist" : next;
}

/**
 * True while a keeper spot is held from a player who is not a keeper (the
 * TS twin of app.keeper_held, used only for drawing; Postgres decides).
 * keepersOpenAt is undefined when positions do not matter or the hours are 0.
 * Pure.
 */
export function keeperHeld(
  now: Date,
  keepersOpenAt: string | undefined,
  role: SpotRole,
  favouritePosition: SpotRole | undefined,
): boolean {
  return (
    keepersOpenAt !== undefined &&
    role === "keeper" &&
    favouritePosition !== "keeper" &&
    now.getTime() < new Date(keepersOpenAt).getTime()
  );
}
