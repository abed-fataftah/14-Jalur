import { describe, expect, it } from "vitest";
import {
  START_TIMES,
  addDays,
  calendarWords,
  clockText,
  dateWords,
  gameEnd,
  gameName,
  isOnNow,
  localParts,
  weekStart,
} from "@/lib/game-time";

// Spec 0005: every date and time a game shows is read in club time
// (Asia/Kuala_Lumpur, UTC+8, no daylight saving), never the browser's.

const KL = "Asia/Kuala_Lumpur";
const autoName = ({ weekday, n }: { weekday: string; n: number }) =>
  `${weekday} ${n} vs ${n}`;

describe("localParts", () => {
  it("reads 22:00 UTC as 06:00 the next day in club time (starts_at row)", () => {
    expect(localParts("2027-01-03T22:00:00Z", KL)).toEqual({
      date: "2027-01-04",
      time: "06:00",
      isoWeekday: 1,
    });
  });

  it("numbers Sunday 7 and Monday 1", () => {
    expect(localParts("2026-12-27T15:30:00Z", KL)).toEqual({
      date: "2026-12-27",
      time: "23:30",
      isoWeekday: 7,
    });
    expect(localParts("2026-12-27T16:00:00Z", KL).isoWeekday).toBe(1);
  });

  it("takes a Date as well as a string", () => {
    expect(localParts(new Date("2026-12-24T13:00:00Z"), KL).time).toBe("21:00");
  });
});

describe("addDays", () => {
  it("crosses month and year ends", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });

  it("gives the same date for zero days", () => {
    expect(addDays("2027-01-10", 0)).toBe("2027-01-10");
  });
});

describe("weekStart", () => {
  it("gives the Monday of the week, weeks starting Monday", () => {
    // Sunday 23:30 club time belongs to the week of Monday 21 December.
    expect(weekStart("2026-12-27T15:30:00Z", KL)).toBe("2026-12-21");
    // Half an hour later it is Monday in club time: a new week.
    expect(weekStart("2026-12-27T16:30:00Z", KL)).toBe("2026-12-28");
  });

  it("gives the day itself for a Monday", () => {
    expect(weekStart("2026-12-28T02:00:00Z", KL)).toBe("2026-12-28");
  });
});

describe("gameEnd and isOnNow (listing and On now rows)", () => {
  const startsAt = "2027-01-10T13:00:00Z";

  it("ends a game its length after its start", () => {
    expect(gameEnd(startsAt, 90).toISOString()).toBe(
      "2027-01-10T14:30:00.000Z",
    );
  });

  it("is on from the start until just before the end", () => {
    expect(isOnNow(startsAt, 90, new Date("2027-01-10T12:59:59Z"))).toBe(false);
    expect(isOnNow(startsAt, 90, new Date("2027-01-10T13:00:00Z"))).toBe(true);
    expect(isOnNow(startsAt, 90, new Date("2027-01-10T14:29:59Z"))).toBe(true);
    expect(isOnNow(startsAt, 90, new Date("2027-01-10T14:30:00Z"))).toBe(false);
  });
});

describe("gameName (AC-12)", () => {
  const base = { startsAt: "2026-12-27T15:30:00Z", playersPerSide: 11 };

  it("keeps the name the owner typed", () => {
    expect(gameName({ ...base, name: "Friday futsal" }, KL, autoName)).toBe(
      "Friday futsal",
    );
  });

  it("builds {weekday} {n} vs {n} when no name was typed", () => {
    expect(gameName({ ...base, name: undefined }, KL, autoName)).toBe(
      "Sunday 11 vs 11",
    );
  });

  it("treats a name of only spaces as no name", () => {
    expect(gameName({ ...base, name: "   " }, KL, autoName)).toBe(
      "Sunday 11 vs 11",
    );
  });

  it("takes the weekday in club time, not UTC", () => {
    // Sunday 22:00 UTC is Monday 06:00 in club time.
    expect(
      gameName(
        {
          name: undefined,
          startsAt: "2026-12-27T22:00:00Z",
          playersPerSide: 7,
        },
        KL,
        autoName,
      ),
    ).toBe("Monday 7 vs 7");
  });
});

describe("dateWords, calendarWords and clockText", () => {
  it("shows Sunday 23:30 club time as Sunday 11:30 PM whatever zone runs the code", () => {
    const words = dateWords("2026-12-27T15:30:00Z", KL, "en");
    expect(words.weekdayLong).toBe("Sunday");
    expect(words.weekdayShort).toBe("Sun");
    expect(words.day).toBe("27");
    expect(words.monthShort).toBe("Dec");
    expect(words.monthLong).toBe("December");
    expect(words.time).toMatch(/^11:30\sPM$/u);
  });

  it("reads a calendar date as that day, with no zone shift", () => {
    const words = calendarWords("2026-12-21", "en");
    expect(words.weekdayLong).toBe("Monday");
    expect(words.day).toBe("21");
  });

  it("shows an HH:MM start as clock text", () => {
    expect(clockText("21:00", "en")).toMatch(/^9:00\sPM$/u);
    expect(clockText("06:15", "en")).toMatch(/^6:15\sAM$/u);
  });
});

describe("START_TIMES", () => {
  it("offers 06:00 to 23:45 in 15 minute steps", () => {
    expect(START_TIMES).toHaveLength(72);
    expect(START_TIMES[0]).toBe("06:00");
    expect(START_TIMES[1]).toBe("06:15");
    expect(START_TIMES.at(-1)).toBe("23:45");
    expect(new Set(START_TIMES).size).toBe(72);
  });
});
