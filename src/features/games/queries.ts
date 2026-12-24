import "server-only";
import { getLocale, getTranslations } from "next-intl/server";
import { holdsPower } from "@/lib/auth/admin-gate";
import type { Caller } from "@/lib/auth/caller";
import { getClubSettings } from "@/lib/club";
import { serverEnv } from "@/lib/env";
import {
  gameEnd,
  gameName,
  isOnNow,
  localParts,
  type AutoName,
} from "@/lib/game-time";
import type { SpotRole } from "@/lib/pitch/types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export type GameStatus = "open" | "cancelled" | "closed";

const STATUSES: readonly GameStatus[] = ["open", "cancelled", "closed"];
const ROLES: readonly SpotRole[] = [
  "keeper",
  "defender",
  "midfielder",
  "forward",
  "any",
];

function oneOf<T extends string>(list: readonly T[], value: string): T {
  const found = list.find((item) => item === value);
  if (found === undefined) {
    throw new Error(`games.unexpected_value: ${value}`);
  }
  return found;
}

/** What every game read shows. No names, phones or money but the price. */
type GameBase = {
  readonly id: string;
  /** The typed name, else "{weekday} {n} vs {n}" (AC-12). */
  readonly name: string;
  readonly startsAt: string;
  readonly durationMinutes: number;
  readonly playersPerSide: number;
  readonly formation: string;
  readonly playerLimit: number;
  readonly priceSen: number;
  readonly positionsMatter: boolean;
  readonly status: GameStatus;
  /** Open spots minus active bookings. */
  readonly spotsLeft: number;
  /** The start has passed (read when the data was read). */
  readonly started: boolean;
  /** Open and between its start and its end: "On now" (AC-11). */
  readonly onNow: boolean;
};

/** A game on the list (AC-11). */
export type ListedGame = GameBase & {
  readonly fieldName: string;
  /** Slots with an active booking, for the mini pitch. */
  readonly takenSlots: readonly number[];
  /** The caller's own booked slot: "You're in". */
  readonly ownSlot: number | undefined;
};

export type GameSpot = {
  readonly slotNo: number;
  readonly role: SpotRole;
  readonly taken: boolean;
};

/** A game page (AC-13). */
export type GameView = GameBase & {
  readonly field: {
    readonly name: string;
    readonly address: string | undefined;
    readonly mapUrl: string | undefined;
  };
  /** Open spots in slot order. */
  readonly spots: readonly GameSpot[];
  readonly bookedCount: number;
};

/** A game as the edit form and the owner view need it (AC-6, AC-14). */
export type GameForEdit = GameView & {
  readonly version: number;
  readonly fieldId: string;
  readonly typedName: string | undefined;
  readonly fieldCostSen: number | undefined;
  /** Club local date and start, as the form holds them. */
  readonly localDate: string;
  readonly localStart: string;
  readonly series:
    { readonly id: string; readonly running: boolean } | undefined;
};

export type FieldOption = { readonly id: string; readonly name: string };

type SpotRow = {
  readonly slot_no: number;
  readonly role: string;
  readonly status: string;
  readonly bookings: readonly {
    readonly person_id: string;
    readonly status: string;
  }[];
};

type GameRow = {
  readonly id: string;
  readonly name: string | null;
  readonly starts_at: string;
  readonly duration_minutes: number;
  readonly players_per_side: number;
  readonly formation: string;
  readonly player_limit: number;
  readonly price_sen: number;
  readonly positions_matter: boolean;
  readonly status: string;
  readonly spots: readonly SpotRow[];
};

const GAME_COLUMNS =
  "id, name, starts_at, duration_minutes, players_per_side, formation, player_limit, price_sen, positions_matter, status, spots (slot_no, role, status, bookings (person_id, status))";

async function namer(): Promise<{
  readonly timeZone: string;
  readonly name: (row: GameRow) => string;
}> {
  const [{ timeZone }, t, locale] = await Promise.all([
    getClubSettings(),
    getTranslations("games"),
    getLocale(),
  ]);
  const autoName: AutoName = (values) => t("autoName", values);
  return {
    timeZone,
    name: (row) =>
      gameName(
        {
          name: row.name ?? undefined,
          startsAt: row.starts_at,
          playersPerSide: row.players_per_side,
        },
        timeZone,
        autoName,
        locale,
      ),
  };
}

function openSpots(row: GameRow): readonly SpotRow[] {
  return row.spots
    .filter((spot) => spot.status === "open")
    .toSorted((a, b) => a.slot_no - b.slot_no);
}

function isTaken(spot: SpotRow): boolean {
  return spot.bookings.some((booking) => booking.status === "active");
}

function toBase(row: GameRow, name: string, now: Date): GameBase {
  const open = openSpots(row);
  const status = oneOf(STATUSES, row.status);
  return {
    id: row.id,
    name,
    startsAt: row.starts_at,
    durationMinutes: row.duration_minutes,
    playersPerSide: row.players_per_side,
    formation: row.formation,
    playerLimit: row.player_limit,
    priceSen: row.price_sen,
    positionsMatter: row.positions_matter,
    status,
    spotsLeft: open.filter((spot) => !isTaken(spot)).length,
    started: new Date(row.starts_at).getTime() <= now.getTime(),
    onNow:
      status === "open" && isOnNow(row.starts_at, row.duration_minutes, now),
  };
}

/**
 * The games on the home page (AC-11), soonest first: open games until their
 * end, cancelled games until their start. Anyone may read it, signed in or
 * not. A person caller learns which game they hold an active booking in.
 */
export async function listUpcomingGames(
  caller: Caller,
): Promise<readonly ListedGame[]> {
  const now = new Date();
  // The longest game is 120 minutes, so nothing that started earlier is listed.
  const earliest = new Date(now.getTime() - 120 * 60_000).toISOString();
  const [{ name }, { data, error }] = await Promise.all([
    namer(),
    createSupabaseAdminClient()
      .from("games")
      .select(`${GAME_COLUMNS}, fields (name)`)
      .eq("club_id", serverEnv().DEFAULT_CLUB_ID)
      .in("status", ["open", "cancelled"])
      .gt("starts_at", earliest)
      .eq("spots.bookings.status", "active")
      .order("starts_at")
      .order("id"),
  ]);
  if (error) {
    throw new Error(`games.list_failed: ${error.code}`);
  }

  const personId = caller.kind === "person" ? caller.personId : undefined;
  return data
    .filter((row) =>
      row.status === "open"
        ? gameEnd(row.starts_at, row.duration_minutes) > now
        : new Date(row.starts_at) > now,
    )
    .map((row): ListedGame => {
      const open = openSpots(row);
      const own = open.find((spot) =>
        spot.bookings.some(
          (booking) =>
            booking.status === "active" && booking.person_id === personId,
        ),
      );
      return {
        ...toBase(row, name(row), now),
        fieldName: row.fields.name,
        takenSlots: open.filter(isTaken).map((spot) => spot.slot_no),
        ownSlot: row.status === "open" ? own?.slot_no : undefined,
      };
    });
}

async function readGame(gameId: string) {
  const { data, error } = await createSupabaseAdminClient()
    .from("games")
    .select(
      `${GAME_COLUMNS}, version, field_id, field_cost_sen, series_id, fields (name, address, map_url), game_series (stopped_at)`,
    )
    .eq("id", gameId)
    .eq("spots.bookings.status", "active")
    .maybeSingle();
  if (error) {
    throw new Error(`games.read_failed: ${error.code}`);
  }
  return data ?? undefined;
}

function toView(
  row: NonNullable<Awaited<ReturnType<typeof readGame>>>,
  name: string,
): GameView {
  const open = openSpots(row);
  return {
    ...toBase(row, name, new Date()),
    field: {
      name: row.fields.name,
      address: row.fields.address ?? undefined,
      mapUrl: row.fields.map_url ?? undefined,
    },
    spots: open.map((spot) => ({
      slotNo: spot.slot_no,
      role: oneOf(ROLES, spot.role),
      taken: isTaken(spot),
    })),
    bookedCount: open.filter(isTaken).length,
  };
}

/**
 * One game for its page (AC-13), any status, signed in or not. Taken spots
 * carry no names. Undefined when there is no such game. The caller checks
 * the id with gameIdSchema before calling.
 */
export async function getGame(
  _caller: Caller,
  gameId: string,
): Promise<GameView | undefined> {
  const [{ name }, row] = await Promise.all([namer(), readGame(gameId)]);
  return row === undefined ? undefined : toView(row, name(row));
}

/**
 * One game for the owner view and the edit form: the page's data plus the
 * version the form sends back, the field cost and the weekly series. Only
 * for the owner and helpers holding the games power, undefined for anyone
 * else and when there is no such game.
 */
export async function getGameForEdit(
  caller: Caller,
  gameId: string,
): Promise<GameForEdit | undefined> {
  if (caller.kind !== "person" || !holdsPower(caller, "games")) {
    return undefined;
  }
  const [{ name, timeZone }, row] = await Promise.all([
    namer(),
    readGame(gameId),
  ]);
  if (row === undefined) {
    return undefined;
  }
  const local = localParts(row.starts_at, timeZone);
  return {
    ...toView(row, name(row)),
    version: row.version,
    fieldId: row.field_id,
    typedName: row.name ?? undefined,
    fieldCostSen: row.field_cost_sen ?? undefined,
    localDate: local.date,
    localStart: local.time,
    series:
      row.series_id === null
        ? undefined
        : {
            id: row.series_id,
            running: row.game_series?.stopped_at === null,
          },
  };
}

/** The club's active fields by name, for the game form. Admins with the games power only. */
export async function listFields(
  caller: Caller,
): Promise<readonly FieldOption[]> {
  if (caller.kind !== "person" || !holdsPower(caller, "games")) {
    return [];
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("fields")
    .select("id, name")
    .eq("club_id", serverEnv().DEFAULT_CLUB_ID)
    .is("archived_at", null)
    .order("name");
  if (error) {
    throw new Error(`games.fields_failed: ${error.code}`);
  }
  return data.map((row) => ({ id: row.id, name: row.name }));
}
