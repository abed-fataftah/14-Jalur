/** The six helper powers the owner can give (spec 0004, AC-13). */
export const POWERS = [
  "bookings",
  "games",
  "payments",
  "cash",
  "players",
  "team",
] as const;
export type Power = (typeof POWERS)[number];

export type Role = "owner" | "helper" | "player";
export type MemberStatus = "active" | "blocked" | "merged" | "removed";
export type Position = "keeper" | "defender" | "midfielder" | "forward" | "any";
