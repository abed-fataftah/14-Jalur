import { describe, expect, it, vi } from "vitest";

// games/queries.ts is server only and reads the database. Only its pure
// keepersOpenAt is used here, so its edges are stubbed.
vi.mock("server-only", () => ({}));
vi.mock("next-intl/server", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({}));

import { keepersOpenAt } from "@/features/games/queries";
import {
  DROP_RADIUS,
  LIFT_DISTANCE,
  dropSteps,
  dropTarget,
  edgeScroll,
  keeperHeld,
  keyboardSteps,
  liftsAt,
} from "@/lib/pitch/drag";

// Spec 0006: the drag and keyboard paths (AC-5, AC-18) and the keeper hold
// as the page draws it (AC-4). Postgres decides every write; these decide
// only what the screen shows and where a drop lands.

describe("liftsAt", () => {
  it("does not lift the card for a small wobble", () => {
    expect(liftsAt({ x: 10, y: 10 }, { x: 13, y: 13 })).toBe(false);
  });

  it("lifts once the pointer has moved the lift distance", () => {
    expect(liftsAt({ x: 0, y: 0 }, { x: LIFT_DISTANCE, y: 0 })).toBe(true);
    expect(liftsAt({ x: 0, y: 0 }, { x: 0, y: -LIFT_DISTANCE - 1 })).toBe(true);
  });
});

describe("dropTarget (AC-18)", () => {
  const spots = [
    { slotNo: 1, centre: { x: 100, y: 100 } },
    { slotNo: 2, centre: { x: 200, y: 100 } },
    { slotNo: 3, centre: { x: 300, y: 100 } },
  ];

  it("lands on the nearest spot inside the radius", () => {
    expect(dropTarget({ x: 190, y: 110 }, spots)).toBe(2);
  });

  it("gives undefined for a drop outside every spot's radius", () => {
    expect(dropTarget({ x: 150, y: 300 }, spots)).toBeUndefined();
  });

  it("counts a drop exactly on the radius as inside", () => {
    expect(dropTarget({ x: 100 + DROP_RADIUS, y: 100 }, spots)).toBe(1);
    expect(
      dropTarget({ x: 100 + DROP_RADIUS + 0.5, y: 100 }, [spots[0]!]),
    ).toBeUndefined();
  });

  it("picks the lower slot when two spots are equally near", () => {
    expect(dropTarget({ x: 150, y: 100 }, spots, 60)).toBe(1);
    expect(dropTarget({ x: 150, y: 100 }, spots.toReversed(), 60)).toBe(1);
  });

  it("gives undefined when there are no open spots", () => {
    expect(dropTarget({ x: 100, y: 100 }, [])).toBeUndefined();
  });

  it("takes another radius", () => {
    expect(dropTarget({ x: 120, y: 100 }, spots, 10)).toBeUndefined();
    expect(dropTarget({ x: 120, y: 100 }, spots, 20)).toBe(1);
  });
});

describe("keyboardSteps (AC-18)", () => {
  const slots = [1, 2, 3, 4, 5, 6];
  const all = () => true;

  it("starts at the first spot going forward and the last going back", () => {
    expect(keyboardSteps(slots, undefined, "next", all)).toBe(1);
    expect(keyboardSteps(slots, undefined, "previous", all)).toBe(6);
  });

  it("steps to the next and previous takeable spot", () => {
    expect(keyboardSteps(slots, 3, "next", all)).toBe(4);
    expect(keyboardSteps(slots, 3, "previous", all)).toBe(2);
  });

  it("wraps around at both ends", () => {
    expect(keyboardSteps(slots, 6, "next", all)).toBe(1);
    expect(keyboardSteps(slots, 1, "previous", all)).toBe(6);
  });

  it("skips spots the player may not take", () => {
    const odd = (slot: number) => slot % 2 === 1;

    expect(keyboardSteps(slots, 1, "next", odd)).toBe(3);
    expect(keyboardSteps(slots, 5, "next", odd)).toBe(1);
    expect(keyboardSteps(slots, 1, "previous", odd)).toBe(5);
  });

  it("steps from a slot that is itself not takeable", () => {
    expect(keyboardSteps([2, 4, 6], 3, "next", all)).toBe(4);
    expect(keyboardSteps([2, 4, 6], 3, "previous", all)).toBe(2);
  });

  it("follows slot order even when slots come unsorted", () => {
    expect(keyboardSteps([5, 1, 3], 1, "next", all)).toBe(3);
  });

  it("gives undefined when no spot can be taken", () => {
    expect(keyboardSteps(slots, 2, "next", () => false)).toBeUndefined();
    expect(keyboardSteps([], undefined, "next", all)).toBeUndefined();
  });
});

describe("keeper hold, as drawn (AC-4)", () => {
  const kickoff = "2027-01-10T13:00:00.000Z";
  const opensAt = "2027-01-09T13:00:00.000Z";
  const before = new Date("2027-01-09T12:59:00.000Z");
  const after = new Date("2027-01-09T13:00:00.000Z");

  it("opens keeper spots the keeper hours before kickoff", () => {
    expect(keepersOpenAt(kickoff, true, 24)).toBe(opensAt);
    expect(keepersOpenAt(kickoff, true, 72)).toBe("2027-01-07T13:00:00.000Z");
  });

  it("holds nothing when positions do not matter or the hours are 0", () => {
    expect(keepersOpenAt(kickoff, false, 24)).toBeUndefined();
    expect(keepersOpenAt(kickoff, true, 0)).toBeUndefined();
  });

  it("holds a keeper spot from an outfield player until it opens", () => {
    expect(keeperHeld(before, opensAt, "keeper", "defender")).toBe(true);
    expect(keeperHeld(after, opensAt, "keeper", "defender")).toBe(false);
  });

  it("holds it from a player with no favourite position too", () => {
    expect(keeperHeld(before, opensAt, "keeper", undefined)).toBe(true);
    expect(keeperHeld(before, opensAt, "keeper", "any")).toBe(true);
  });

  it("never holds it from a keeper", () => {
    expect(keeperHeld(before, opensAt, "keeper", "keeper")).toBe(false);
  });

  it("never holds an outfield spot", () => {
    expect(keeperHeld(before, opensAt, "defender", "forward")).toBe(false);
  });

  it("holds nothing when there is no opening time", () => {
    expect(keeperHeld(before, undefined, "keeper", "defender")).toBe(false);
  });
});

describe("dropSteps, the waitlist as the last keyboard stop (spec 0010, AC-28)", () => {
  const slots = [2, 5];

  it("goes through the spots, then the waitlist, then round again", () => {
    expect(dropSteps(slots, true, undefined, "next")).toBe(2);
    expect(dropSteps(slots, true, 5, "next")).toBe("waitlist");
    expect(dropSteps(slots, true, "waitlist", "next")).toBe(2);
    expect(dropSteps(slots, true, "waitlist", "previous")).toBe(5);
    expect(dropSteps(slots, true, 2, "previous")).toBe("waitlist");
  });

  it("leaves the waitlist out when the player may not join", () => {
    expect(dropSteps(slots, false, 5, "next")).toBe(2);
    expect(dropSteps([], false, undefined, "next")).toBeUndefined();
  });

  it("is the only stop on a full game", () => {
    expect(dropSteps([], true, undefined, "next")).toBe("waitlist");
    expect(dropSteps([], true, "waitlist", "next")).toBe("waitlist");
  });
});

describe("edgeScroll, holding a card at the edge (spec 0010, AC-28)", () => {
  const HEIGHT = 800;

  it("does not scroll in the middle of the screen", () => {
    expect(edgeScroll(400, HEIGHT)).toBe(0);
    expect(edgeScroll(96, HEIGHT)).toBe(0);
    expect(edgeScroll(704, HEIGHT)).toBe(0);
  });

  it("scrolls up near the top and down near the bottom, faster at the edge", () => {
    expect(edgeScroll(60, HEIGHT)).toBeLessThan(0);
    expect(edgeScroll(740, HEIGHT)).toBeGreaterThan(0);
    expect(edgeScroll(795, HEIGHT)).toBeGreaterThan(edgeScroll(720, HEIGHT));
  });

  it("has a top speed, also past the edge", () => {
    expect(edgeScroll(5000, HEIGHT)).toBe(edgeScroll(HEIGHT, HEIGHT));
    expect(edgeScroll(-5000, HEIGHT)).toBe(edgeScroll(0, HEIGHT));
  });
});
