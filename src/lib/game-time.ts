/**
 * Club time for games (spec 0005). Every date and time a game shows is read
 * in the club's time zone (getClubSettings().timeZone), never the browser's.
 * The club zone has no daylight saving change, so a local date and start
 * name exactly one moment. All functions here are pure.
 */

/** A moment read in club time. */
export type LocalParts = {
  /** "YYYY-MM-DD". */
  readonly date: string;
  /** "HH:MM", 24 hour. */
  readonly time: string;
  /** 1 is Monday, 7 is Sunday. */
  readonly isoWeekday: number;
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function toDate(instant: string | Date): Date {
  return typeof instant === "string" ? new Date(instant) : instant;
}

/** The club local date, time and weekday of a moment. */
export function localParts(
  instant: string | Date,
  timeZone: string,
): LocalParts {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(toDate(instant));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? "";
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}`,
    isoWeekday: WEEKDAYS.indexOf(part("weekday")) + 1,
  };
}

/** Adds days to a "YYYY-MM-DD" date. */
export function addDays(date: string, days: number): string {
  const moment = new Date(`${date}T00:00:00Z`);
  moment.setUTCDate(moment.getUTCDate() + days);
  return moment.toISOString().slice(0, 10);
}

/** The Monday of the moment's week in club time, as "YYYY-MM-DD" (weeks start Monday). */
export function weekStart(startsAt: string | Date, timeZone: string): string {
  const local = localParts(startsAt, timeZone);
  return addDays(local.date, 1 - local.isoWeekday);
}

/** When a game ends: its start plus its length. */
export function gameEnd(startsAt: string, durationMinutes: number): Date {
  return new Date(toDate(startsAt).getTime() + durationMinutes * 60_000);
}

/** True from a game's start until its end. */
export function isOnNow(
  startsAt: string,
  durationMinutes: number,
  now: Date,
): boolean {
  return (
    toDate(startsAt).getTime() <= now.getTime() &&
    gameEnd(startsAt, durationMinutes).getTime() > now.getTime()
  );
}

/** The words of a moment in club time, for showing. */
export type DateWords = {
  readonly weekdayLong: string;
  readonly weekdayShort: string;
  readonly day: string;
  readonly monthShort: string;
  readonly monthLong: string;
  readonly time: string;
};

/** A moment's weekday, day, month and time in club time, in the reader's language. */
export function dateWords(
  instant: string | Date,
  timeZone: string,
  locale: string,
): DateWords {
  const moment = toDate(instant);
  const pick = (options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat(locale, { timeZone, ...options }).format(moment);
  return {
    weekdayLong: pick({ weekday: "long" }),
    weekdayShort: pick({ weekday: "short" }),
    day: pick({ day: "numeric" }),
    monthShort: pick({ month: "short" }),
    monthLong: pick({ month: "long" }),
    time: pick({ hour: "numeric", minute: "2-digit" }),
  };
}

/** The words of a "YYYY-MM-DD" date, read as that calendar day. */
export function calendarWords(date: string, locale: string): DateWords {
  return dateWords(`${date}T12:00:00Z`, "UTC", locale);
}

/** An "HH:MM" start as the reader's clock text, for the start picker. */
export function clockText(time: string, locale: string): string {
  return dateWords(`2000-01-03T${time}:00Z`, "UTC", locale).time;
}

/** Builds the auto name "{weekday} {n} vs {n}" from its parts (games.autoName). */
export type AutoName = (values: {
  readonly weekday: string;
  readonly n: number;
}) => string;

/**
 * A game's name (AC-12): the one the owner typed, else "{weekday} {n} vs {n}"
 * with the weekday in club time, for example "Monday 11 vs 11". The same name
 * shows on the list, the game page, the owner view and the browser title.
 */
export function gameName(
  game: {
    readonly name: string | undefined;
    readonly startsAt: string;
    readonly playersPerSide: number;
  },
  timeZone: string,
  autoName: AutoName,
  locale: string = "en",
): string {
  if (game.name !== undefined && game.name.trim() !== "") {
    return game.name;
  }
  return autoName({
    weekday: dateWords(game.startsAt, timeZone, locale).weekdayLong,
    n: game.playersPerSide,
  });
}

/** Every start the form offers: 06:00 to 23:45 in 15 minute steps, club time. */
export const START_TIMES: readonly string[] = Array.from(
  { length: (24 - 6) * 4 },
  (_, index) => {
    const minutes = 6 * 60 + index * 15;
    const hour = String(Math.floor(minutes / 60)).padStart(2, "0");
    const minute = String(minutes % 60).padStart(2, "0");
    return `${hour}:${minute}`;
  },
);
