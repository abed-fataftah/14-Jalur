/**
 * Motion timings come from the CSS tokens (src/app/tokens.css), never from
 * numbers in components. Under reduced motion tokens.css sets every duration
 * to 0, so Motion follows it with no extra check.
 */

export type DurationToken =
  | "--dur-fast-1"
  | "--dur-fast-2"
  | "--dur-mod-1"
  | "--dur-mod-2"
  | "--dur-slow-1"
  | "--dur-slow-2";

export type EaseToken =
  | "--ease-standard"
  | "--ease-enter"
  | "--ease-exit"
  | "--ease-expr-standard"
  | "--ease-expr-enter"
  | "--ease-expr-exit";

export type CubicBezier = readonly [number, number, number, number];

/** The springs of the motion table in pages/game.md. */
export const DROP_SPRING = {
  type: "spring",
  stiffness: 300,
  damping: 22,
  mass: 1,
} as const;
export const LAYOUT_SPRING = {
  type: "spring",
  stiffness: 300,
  damping: 30,
  mass: 1,
} as const;

function cssValue(name: string): string {
  if (typeof document === "undefined") {
    return "";
  }
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
}

/** A CSS time ("240ms" or "0.24s") in seconds, 0 when it is not a time. Pure. */
export function parseSeconds(value: string): number {
  const match = /^(\d+(?:\.\d+)?)(ms|s)$/.exec(value.trim());
  if (match === null) {
    return 0;
  }
  const amount = Number(match[1]);
  return match[2] === "ms" ? amount / 1000 : amount;
}

/** A CSS cubic-bezier() as Motion's four numbers, linear when it is not one. Pure. */
export function parseBezier(value: string): CubicBezier {
  const match = /^cubic-bezier\(([^)]+)\)$/.exec(value.trim());
  const numbers = match?.[1]?.split(",").map((part) => Number(part.trim()));
  return numbers !== undefined &&
    numbers.length === 4 &&
    numbers.every((n) => Number.isFinite(n))
    ? [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 1, numbers[3] ?? 1]
    : [0, 0, 1, 1];
}

/** A duration token in seconds, read from the page (0 on the server). */
export function tokenSeconds(name: DurationToken): number {
  return parseSeconds(cssValue(name));
}

/** An easing token as Motion's cubic bezier, read from the page. */
export function tokenEase(name: EaseToken): CubicBezier {
  return parseBezier(cssValue(name));
}

/** A tween from two tokens, for Motion's transition prop. */
export function tokenTween(
  duration: DurationToken,
  ease: EaseToken,
): { readonly duration: number; readonly ease: CubicBezier } {
  return { duration: tokenSeconds(duration), ease: tokenEase(ease) };
}
