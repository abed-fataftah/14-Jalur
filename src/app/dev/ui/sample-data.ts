import type { CardState, PitchSpot, SpotRole } from "@/lib/pitch/types";

// Sample data for the /dev/ui gallery only. Made up names, never real people.
// This file is outside the literal text lint rule on purpose (spec 0003, AC-17).

export type SamplePlayer = {
  readonly name: string;
  readonly spotRole: SpotRole;
  readonly paid: boolean;
};

/** A drawn stand in for the "has photo" state. Not a real person. */
export const SAMPLE_PHOTO = "/dev/sample-player.svg";

export const SAMPLE_PLAYERS: readonly SamplePlayer[] = [
  { name: "Danial", spotRole: "forward", paid: true },
  { name: "Aiman", spotRole: "midfielder", paid: false },
  { name: "Hafiz", spotRole: "keeper", paid: true },
];

const NAMES = [
  "Hafiz",
  "Aiman",
  "Danial",
  "Irfan",
  "Syafiq",
  "Amir",
  "Faris",
  "Haziq",
  "Zul",
  "Nabil",
  "Iskandar",
  "Luqman",
  "Arif",
  "Rizal",
] as const;

const ROLE_BY_LINE: Readonly<Record<string, SpotRole>> = {
  k: "keeper",
  d: "defender",
  m: "midfielder",
  f: "forward",
};

type SpotPlan = {
  readonly role: string;
  readonly booked: boolean;
  readonly state?: CardState;
  readonly photo?: boolean;
  readonly closed?: boolean;
  /** Held for someone on the waitlist, or for you (spec 0010). */
  readonly offered?: "you" | "other";
};

function buildSpots(plan: readonly SpotPlan[]): readonly PitchSpot[] {
  return plan.map((item, index): PitchSpot => {
    const name = NAMES[index % NAMES.length] ?? "";
    return {
      slotNo: index + 1,
      role: ROLE_BY_LINE[item.role] ?? "any",
      status:
        item.closed === true
          ? "closed"
          : item.offered === "you"
            ? "offered-you"
            : item.offered === "other"
              ? "offered"
              : "open",
      player: item.booked
        ? {
            name,
            photoUrl: item.photo === true ? SAMPLE_PHOTO : undefined,
            state: item.state ?? "default",
          }
        : undefined,
    };
  });
}

/** 7 a side, 2-3-1, sixteen slots: two sides and two bench places. Given out of order. */
export const SAMPLE_SEVEN_SPOTS: readonly PitchSpot[] = [
  ...buildSpots([
    { role: "k", booked: true, photo: true },
    { role: "d", booked: true },
    { role: "d", booked: false },
    { role: "m", booked: true, state: "yours", photo: true },
    { role: "m", booked: false, offered: "you" },
    { role: "m", booked: true, state: "pending" },
    { role: "f", booked: false },
    { role: "k", booked: true },
    { role: "d", booked: false },
    { role: "d", booked: true, state: "failed" },
    { role: "m", booked: false, offered: "other" },
    { role: "m", booked: true, photo: true },
    { role: "m", booked: false, closed: true },
    { role: "f", booked: true },
    { role: "any", booked: true },
    { role: "any", booked: false },
  ]),
].reverse();

/** 11 a side, 4-2-3-1, an any spot game (positions do not matter). */
export const SAMPLE_ELEVEN_SPOTS: readonly PitchSpot[] = buildSpots(
  Array.from({ length: 22 }, (_, index) => ({
    role: "any",
    booked: index % 3 !== 1,
    photo: index % 4 === 0,
  })),
);

/** The team lineup: 11 a side, 4-3-3, one team, three on the bench. */
export const SAMPLE_LINEUP_SPOTS: readonly PitchSpot[] = buildSpots([
  { role: "k", booked: true, photo: true },
  { role: "d", booked: true },
  { role: "d", booked: true },
  { role: "d", booked: false },
  { role: "d", booked: true },
  { role: "m", booked: true },
  { role: "m", booked: true, photo: true },
  { role: "m", booked: true },
  { role: "f", booked: false },
  { role: "f", booked: true },
  { role: "f", booked: true },
  { role: "any", booked: true },
  { role: "any", booked: true },
  { role: "any", booked: false },
]);
