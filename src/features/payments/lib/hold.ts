/** Whole hours and minutes left on a hold, rounded up to the next minute. */
export type HoldLeft = {
  readonly hours: number;
  readonly minutes: number;
};

/**
 * The time left on a pay first hold as hours and minutes, counted from the
 * seconds the server gave and the seconds passed on this screen since then
 * (spec 0008, AC-32). Rounded up, so "1 minute" shows until the hold ends,
 * and never below zero. Pure.
 */
export function holdLeft(secondsLeft: number, secondsPassed: number): HoldLeft {
  const remaining = Math.max(0, secondsLeft - secondsPassed);
  const totalMinutes = Math.ceil(remaining / 60);
  return {
    hours: Math.floor(totalMinutes / 60),
    minutes: totalMinutes % 60,
  };
}

/** True once nothing is left on the hold. Pure. */
export function holdEnded(left: HoldLeft): boolean {
  return left.hours === 0 && left.minutes === 0;
}
