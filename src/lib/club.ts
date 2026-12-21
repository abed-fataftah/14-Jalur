import "server-only";
import { cache } from "react";
import { serverEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export type ClubSettings = {
  readonly timeZone: string;
  readonly currency: string;
};

/**
 * The club's time zone and currency, read from the club row named by
 * DEFAULT_CLUB_ID (spec 0002). React cache() makes one request read it once.
 * This is not a shared cache: the values are the same for every visitor.
 * A missing row or a failed read is unexpected, so it throws. There is no
 * fallback value.
 */
export const getClubSettings = cache(async (): Promise<ClubSettings> => {
  const clubId = serverEnv().DEFAULT_CLUB_ID;
  const { data, error } = await createSupabaseAdminClient()
    .from("clubs")
    .select("time_zone, currency")
    .eq("id", clubId)
    .maybeSingle();

  if (error || !data) {
    logger.error("club.settings_unavailable", {
      clubId,
      code: error?.code ?? null,
      message: error?.message ?? "club row not found",
    });
    throw new Error("club.settings_unavailable");
  }

  return { timeZone: data.time_zone, currency: data.currency };
});
