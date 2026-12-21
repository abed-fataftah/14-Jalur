import "server-only";

/**
 * The club's time zone and currency. The real source is the club record
 * (spec 0001, "Where each value comes from"). That table arrives with
 * feature 3, which replaces the body of this function with a read of it.
 * Until then these are the values the spec names for the one club.
 */
export type ClubSettings = { timeZone: string; currency: string };

export async function getClubSettings(): Promise<ClubSettings> {
  return { timeZone: "Asia/Kuala_Lumpur", currency: "MYR" };
}
