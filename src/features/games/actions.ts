"use server";

import { revalidatePath } from "next/cache";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { trackEvent } from "@/lib/track";
import {
  addFieldSchema,
  cancelGameSchema,
  checkGameForm,
  createGameSchema,
  stopSeriesSchema,
  updateGameSchema,
  type AddFieldInput,
  type CancelGameInput,
  type CreateGameInput,
  type GameFormErrors,
  type StopSeriesInput,
  type UpdateGameInput,
} from "./schemas";

/** A save the form can show: success, a field error map, or a named error. */
export type GameSaveResult<T> =
  | ActionResult<T>
  | {
      readonly ok: false;
      readonly error: "form";
      readonly fields: GameFormErrors;
    };

function field(data: unknown, key: string): string {
  return typeof data === "object" && data !== null && key in data
    ? String((data as Record<string, unknown>)[key])
    : "";
}

function numberField(data: unknown, key: string): number {
  const value = Number(field(data, key));
  return Number.isSafeInteger(value) ? value : 0;
}

/** A visitor never reaches a wrapper: they get not_signed_in here (AC-15). */
async function signedIn(): Promise<boolean> {
  return (await getCaller()).kind === "person";
}

function refreshGamePages(gameId: string): void {
  revalidatePath("/");
  revalidatePath(`/g/${gameId}`);
  revalidatePath(`/admin/games/${gameId}`);
}

/**
 * Makes a game, and with repeat on its weekly series too (the owner, or a
 * helper with the games power, checked in app.create_game). The request id
 * is made when the form opens, so a retry after a timeout makes one game.
 */
export async function createGame(
  input: CreateGameInput,
): Promise<GameSaveResult<{ readonly gameId: string }>> {
  const parsed = createGameSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  const checked = checkGameForm(parsed.data.form);
  if (!checked.ok) {
    return { ok: false, error: "form", fields: checked.errors };
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const game = checked.details;
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("create_game", {
    request_id: parsed.data.requestId,
    field_id: game.fieldId,
    local_date: game.localDate,
    local_start: game.localStart,
    duration_minutes: game.durationMinutes,
    players_per_side: game.playersPerSide,
    formation: game.formation,
    player_limit: game.playerLimit,
    price_sen: game.priceSen,
    positions_matter: game.positionsMatter,
    keepers_open_hours: game.keepersOpenHours,
    repeat_weekly: game.repeatWeekly,
    field_cost_sen: game.fieldCostSen,
    name: game.name,
    payment_timing: game.paymentTiming,
    hold_minutes: game.holdMinutes,
    cancel_hours: game.cancelHours,
  });
  if (error) {
    return failFromDatabase(error, "createGame");
  }

  const gameId = field(data, "game_id");
  trackEvent("game_created");
  refreshGamePages(gameId);
  return ok({ gameId });
}

/**
 * Saves an edit of an open game before kickoff. Refused with game_changed
 * when someone saved since the form loaded. "series" also writes the new
 * details to the running weekly series. repriceBooked gives a new price to
 * everyone booked; moveBookingIds names the last to book when there are
 * fewer spots than people (booked_changed when that is no longer them).
 */
export async function updateGame(
  input: UpdateGameInput,
): Promise<GameSaveResult<{ readonly version: number }>> {
  const parsed = updateGameSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  const checked = checkGameForm(parsed.data.form);
  if (!checked.ok) {
    return { ok: false, error: "form", fields: checked.errors };
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const game = checked.details;
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("update_game", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
    expected_version: parsed.data.expectedVersion,
    field_id: game.fieldId,
    local_date: game.localDate,
    local_start: game.localStart,
    duration_minutes: game.durationMinutes,
    players_per_side: game.playersPerSide,
    formation: game.formation,
    player_limit: game.playerLimit,
    price_sen: game.priceSen,
    positions_matter: game.positionsMatter,
    keepers_open_hours: game.keepersOpenHours,
    apply_to: parsed.data.applyTo,
    repeat_weekly: game.repeatWeekly,
    field_cost_sen: game.fieldCostSen,
    name: game.name,
    payment_timing: game.paymentTiming,
    hold_minutes: game.holdMinutes,
    cancel_hours: game.cancelHours,
    reprice_booked: parsed.data.repriceBooked ?? false,
    move_booking_ids:
      parsed.data.moveBookingIds === undefined
        ? undefined
        : [...parsed.data.moveBookingIds],
  });
  if (error) {
    return failFromDatabase(error, "updateGame");
  }

  trackEvent("game_updated");
  refreshGamePages(parsed.data.gameId);
  return ok({ version: numberField(data, "version") });
}

/**
 * Cancels an open game before kickoff. Bookings stay as a record; every
 * booking charge is reversed and paid money becomes credit (spec 0011). With stopSeries, the weekly game stops too.
 */
export async function cancelGame(
  input: CancelGameInput,
): Promise<ActionResult<undefined>> {
  const parsed = cancelGameSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("cancel_game", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
    stop_series: parsed.data.stopSeries,
  });
  if (error) {
    return failFromDatabase(error, "cancelGame");
  }

  trackEvent("game_cancelled");
  refreshGamePages(parsed.data.gameId);
  return ok(undefined);
}

/** Stops the weekly series a game belongs to. Games already made stay. */
export async function stopSeries(
  input: StopSeriesInput,
): Promise<ActionResult<undefined>> {
  const parsed = stopSeriesSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("stop_series", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
  });
  if (error) {
    return failFromDatabase(error, "stopSeries");
  }

  refreshGamePages(parsed.data.gameId);
  return ok(undefined);
}

/** Adds a field to the club, for the game form's Field select. */
export async function addField(
  input: AddFieldInput,
): Promise<ActionResult<{ readonly fieldId: string; readonly name: string }>> {
  const parsed = addFieldSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("add_field", {
    request_id: parsed.data.requestId,
    name: parsed.data.name,
    address: parsed.data.address === "" ? undefined : parsed.data.address,
    map_url: parsed.data.mapUrl === "" ? undefined : parsed.data.mapUrl,
  });
  if (error) {
    return failFromDatabase(error, "addField");
  }

  trackEvent("field_added");
  return ok({ fieldId: field(data, "field_id"), name: field(data, "name") });
}
