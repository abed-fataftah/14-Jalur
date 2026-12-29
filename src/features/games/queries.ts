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
import {
  getLeaveTerms,
  type LeaveTerms,
} from "@/features/cancellations/queries";
import { inMarkWindow } from "@/features/cancellations/schemas";
import type { PaymentTiming } from "@/features/games/schemas";
import {
  getWaitlist,
  getWaitlistQueue,
  listMyWaiting,
  type OfferedSpot,
  type WaitingKind,
  type WaitingRow,
  type WaitlistView,
} from "@/features/waitlist/queries";
import { lastFour } from "@/lib/phone";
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
  /** Open spots minus active bookings and spots held for someone on the waitlist. */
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
  /** The caller waits for this game, or a spot is held for them (spec 0010, AC-27). */
  readonly waiting: WaitingKind | undefined;
};

/** Who holds a taken spot, shown only to callers with an active member row (spec 0006, AC-1). */
export type SpotPlayer = {
  readonly name: string;
  readonly isYou: boolean;
  /** The booking's id: the card keeps it while it moves. */
  readonly bookingId: string;
};

export type GameSpot = {
  readonly slotNo: number;
  readonly role: SpotRole;
  readonly taken: boolean;
  /** Undefined for an open spot, and for a taken one the caller may not name. */
  readonly player: SpotPlayer | undefined;
  /** Held by a waitlist offer: for the caller, or for someone else (spec 0010, AC-5). */
  readonly offered: "you" | "other" | undefined;
};

/** One row of "Playing {n} of {limit}", in slot order (spec 0006, AC-1). */
export type PlayingRow = {
  readonly slotNo: number;
  readonly role: SpotRole;
  readonly name: string;
  readonly isYou: boolean;
};

/** The signed in caller as the booking screen needs them (spec 0006). */
export type GameViewer = {
  readonly displayName: string;
  readonly favouritePosition: SpotRole;
  /** An active member row in the game's club: names show and booking is allowed. */
  readonly active: boolean;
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
  readonly keepersOpenHours: number;
  /** When held keeper spots open to everyone. Undefined when positions do not matter or the hours are 0. */
  readonly keepersOpenAt: string | undefined;
  /** Pay later, or pay first with a hold (spec 0008, AC-30). */
  readonly paymentTiming: PaymentTiming;
  /** The hold length in minutes; undefined for pay later. */
  readonly holdMinutes: number | undefined;
  /** Hours before kickoff when free leaving ends (spec 0011, AC-1). */
  readonly cancelHours: number;
};

/** The player game page (spec 0006, AC-1): the view plus who plays and who is asking. */
export type BookingGameView = GameView & {
  /** Empty unless the caller has an active member row in the club. */
  readonly playing: readonly PlayingRow[];
  /** Names are shown to this caller. */
  readonly namesShown: boolean;
  /** The caller's own active booking. */
  readonly myBooking: { readonly slotNo: number } | undefined;
  /** Undefined for a visitor and a signed in person with no member row. */
  readonly viewer: GameViewer | undefined;
  /** The waitlist as this caller may see it (spec 0010, AC-27). */
  readonly waitlist: WaitlistView;
  /** Free leaving and late drops as this caller may see them (spec 0011). */
  readonly leave: LeaveTerms | undefined;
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
  /**
   * The active bookings in booking order (spec 0011, AC-20): the fewer spots
   * dialog names the last of them.
   */
  readonly booked: readonly BookedForEdit[];
  /** The game's cutoff has passed: people moved out may be on their way (AC-20). */
  readonly cutoffPassed: boolean;
};

/** One active booking as the edit form names it. */
export type BookedForEdit = {
  readonly bookingId: string;
  readonly name: string;
};

export type FieldOption = { readonly id: string; readonly name: string };

type SpotRow = {
  readonly slot_no: number;
  readonly role: string;
  readonly status: string;
  readonly bookings: readonly {
    readonly id: string;
    readonly person_id: string;
    readonly status: string;
    readonly free_until: string;
    readonly hold_until: string | null;
    readonly no_show_at: string | null;
  }[];
  readonly waitlist_offers: readonly { readonly status: string }[];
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
  readonly payment_timing: string;
  readonly hold_minutes: number | null;
  readonly spots: readonly SpotRow[];
};

const GAME_COLUMNS =
  "id, name, starts_at, duration_minutes, players_per_side, formation, player_limit, price_sen, positions_matter, status, payment_timing, hold_minutes, spots (slot_no, role, status, bookings (id, person_id, status, free_until, hold_until, no_show_at), waitlist_offers (status))";

/** The active booking on a spot, if any. Pure. */
function holderOf(spot: SpotRow):
  | {
      readonly personId: string;
      readonly bookingId: string;
      readonly freeUntil: string;
      readonly holdUntil: string | undefined;
      readonly noShow: boolean;
    }
  | undefined {
  const booking = spot.bookings.find((row) => row.status === "active");
  return booking === undefined
    ? undefined
    : {
        personId: booking.person_id,
        bookingId: booking.id,
        freeUntil: booking.free_until,
        holdUntil: booking.hold_until ?? undefined,
        noShow: booking.no_show_at !== null,
      };
}

/** When held keeper spots open: the start minus the keeper hours. Pure. */
export function keepersOpenAt(
  startsAt: string,
  positionsMatter: boolean,
  hours: number,
): string | undefined {
  return positionsMatter && hours > 0
    ? new Date(new Date(startsAt).getTime() - hours * 3_600_000).toISOString()
    : undefined;
}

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

/** Held for someone on the waitlist by a live offer (spec 0010, AC-5). */
function isOffered(spot: SpotRow): boolean {
  return spot.waitlist_offers.some((offer) => offer.status === "live");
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
    spotsLeft: open.filter((spot) => !isTaken(spot) && !isOffered(spot)).length,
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
  const [{ name }, waiting, { data, error }] = await Promise.all([
    namer(),
    listMyWaiting(caller),
    createSupabaseAdminClient()
      .from("games")
      .select(`${GAME_COLUMNS}, fields (name)`)
      .eq("club_id", serverEnv().DEFAULT_CLUB_ID)
      .in("status", ["open", "cancelled"])
      .gt("starts_at", earliest)
      .eq("spots.bookings.status", "active")
      .eq("spots.waitlist_offers.status", "live")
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
        waiting: row.status === "open" ? waiting.get(row.id) : undefined,
      };
    });
}

async function readGame(gameId: string) {
  const { data, error } = await createSupabaseAdminClient()
    .from("games")
    .select(
      `${GAME_COLUMNS}, club_id, keepers_open_hours, cancel_hours, version, stopped_price_sen, field_id, field_cost_sen, series_id, fields (name, address, map_url), game_series (stopped_at)`,
    )
    .eq("id", gameId)
    .eq("spots.bookings.status", "active")
    .eq("spots.waitlist_offers.status", "live")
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
      player: undefined,
      offered: isOffered(spot) ? "other" : undefined,
    })),
    bookedCount: open.filter(isTaken).length,
    keepersOpenHours: row.keepers_open_hours,
    cancelHours: row.cancel_hours,
    keepersOpenAt: keepersOpenAt(
      row.starts_at,
      row.positions_matter,
      row.keepers_open_hours,
    ),
    paymentTiming: row.payment_timing === "first" ? "first" : "later",
    holdMinutes:
      row.payment_timing === "first"
        ? (row.hold_minutes ?? undefined)
        : undefined,
  };
}

/** Display names in the club for these people. */
async function displayNames(
  clubId: string,
  personIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (personIds.length === 0) {
    return new Map();
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("club_members")
    .select("person_id, display_name")
    .eq("club_id", clubId)
    .in("person_id", [...personIds]);
  if (error) {
    throw new Error(`games.names_failed: ${error.code}`);
  }
  return new Map(data.map((row) => [row.person_id, row.display_name]));
}

/**
 * One game for its page (spec 0005 AC-13, spec 0006 AC-1), any status,
 * signed in or not. Names on taken spots and the playing list go only to a
 * caller with an active member row in the game's club; everyone else sees
 * blank taken spots. Undefined when there is no such game. The caller checks
 * the id with gameIdSchema before calling.
 */
export async function getGame(
  caller: Caller,
  gameId: string,
): Promise<BookingGameView | undefined> {
  const [{ name }, row, waitlist, leave] = await Promise.all([
    namer(),
    readGame(gameId),
    getWaitlist(caller, gameId),
    getLeaveTerms(caller, gameId),
  ]);
  if (row === undefined) {
    return undefined;
  }
  const view = toView(row, name(row));
  const member =
    caller.kind === "person" && caller.clubId === row.club_id
      ? caller
      : undefined;
  const personId = caller.kind === "person" ? caller.personId : undefined;
  const namesShown = member?.status === "active";
  const holders = new Map(
    openSpots(row).flatMap((spot) => {
      const holder = holderOf(spot);
      return holder === undefined ? [] : [[spot.slot_no, holder] as const];
    }),
  );
  const names = namesShown
    ? await displayNames(
        row.club_id,
        [...holders.values()].map((holder) => holder.personId),
      )
    : new Map<string, string>();

  const spots = view.spots.map((plain): GameSpot => {
    const spot: GameSpot =
      plain.slotNo === waitlist.offer?.slotNo
        ? { ...plain, offered: "you" }
        : plain;
    const holder = holders.get(spot.slotNo);
    const shown = holder === undefined ? undefined : names.get(holder.personId);
    return holder === undefined || shown === undefined
      ? spot
      : {
          ...spot,
          player: {
            name: shown,
            isYou: holder.personId === personId,
            bookingId: holder.bookingId,
          },
        };
  });
  const mine = [...holders].find(([, holder]) => holder.personId === personId);

  return {
    ...view,
    spots,
    playing: spots.flatMap((spot) =>
      spot.player === undefined
        ? []
        : [
            {
              slotNo: spot.slotNo,
              role: spot.role,
              name: spot.player.name,
              isYou: spot.player.isYou,
            },
          ],
    ),
    namesShown,
    myBooking: mine === undefined ? undefined : { slotNo: mine[0] },
    viewer:
      member === undefined
        ? undefined
        : {
            displayName: member.displayName,
            favouritePosition: member.favouritePosition,
            active: member.status === "active",
          },
    waitlist,
    leave,
  };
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
  const [{ name, timeZone }, row, booked] = await Promise.all([
    namer(),
    readGame(gameId),
    readBookedInOrder(gameId),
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
    booked,
    cutoffPassed:
      new Date(row.starts_at).getTime() - row.cancel_hours * 3_600_000 <=
      Date.now(),
  };
}

/** The game's active bookings by created_at then id, with the club's name for each. */
async function readBookedInOrder(
  gameId: string,
): Promise<readonly BookedForEdit[]> {
  const { data, error } = await createSupabaseAdminClient()
    .from("bookings")
    .select(
      "id, created_at, people!bookings_person_id_fkey (full_name, club_members (club_id, display_name))",
    )
    .eq("game_id", gameId)
    .eq("status", "active")
    .order("created_at")
    .order("id");
  if (error) {
    throw new Error(`games.booked_read_failed: ${error.code}`);
  }
  const clubId = serverEnv().DEFAULT_CLUB_ID;
  return data.map((row) => ({
    bookingId: row.id,
    name:
      row.people.club_members.find((member) => member.club_id === clubId)
        ?.display_name ??
      row.people.full_name ??
      "",
  }));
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

/** One active booking on the owner view (spec 0006, AC-12). */
export type OwnerBooking = {
  readonly bookingId: string;
  readonly slotNo: number;
  readonly role: SpotRole;
  readonly name: string;
  /** The member row is a walk up: shown with the Walk-up tag. */
  readonly walkUp: boolean;
  /** The last 4 digits of the person's phone, when they have one. */
  readonly last4: string | undefined;
  /**
   * Their free time is over and no pay first hold is running, so Remove
   * offers "They dropped late" (spec 0011, AC-8). Postgres checks again.
   */
  readonly mayMarkLate: boolean;
  /** Marked as a no show (spec 0011, AC-10). */
  readonly noShow: boolean;
  /** The caller's own booking: nobody marks their own (AC-10). */
  readonly isSelf: boolean;
};

/** The owner game view (spec 0006, AC-12): the game, who is in, and which tools show. */
export type OwnerGameView = GameView & {
  readonly bookings: readonly OwnerBooking[];
  /** The waitlist in order, with each person's state (spec 0010, AC-17). */
  readonly waiting: readonly WaitingRow[];
  /** Spots held by a waitlist offer, and for whom (AC-21). */
  readonly offers: readonly OfferedSpot[];
  readonly series:
    { readonly id: string; readonly running: boolean } | undefined;
  /** The caller holds the bookings power: add, move and remove show. */
  readonly canBook: boolean;
  /** The caller holds the games power: Edit and Cancel show. */
  readonly canEdit: boolean;
  /** The game's end (start plus length) has passed: the view is read only. */
  readonly ended: boolean;
  /** Sent back by Stop this game, so a change in between is caught (AC-16). */
  readonly version: number;
  /** The price everyone pays since the game was stopped (spec 0011, AC-16). */
  readonly stoppedPriceSen: number | undefined;
  /** No show and Clear show: bookings power, open, within the 7 days (AC-10). */
  readonly canMark: boolean;
  /** Stop this game shows: games and payments, open, within the 7 days (AC-16). */
  readonly canStop: boolean;
};

/**
 * One game for the owner view: every active booking in slot order with its
 * name, Walk-up tag, last 4 phone digits and spot role, and which tools the
 * caller may use. Only for the owner and helpers holding the games or the
 * bookings power, undefined for anyone else and when there is no such game.
 */
export async function getOwnerGame(
  caller: Caller,
  gameId: string,
): Promise<OwnerGameView | undefined> {
  if (caller.kind !== "person") {
    return undefined;
  }
  const canBook = holdsPower(caller, "bookings");
  const canEdit = holdsPower(caller, "games");
  if (!canBook && !canEdit) {
    return undefined;
  }
  const [{ name }, row, queue] = await Promise.all([
    namer(),
    readGame(gameId),
    getWaitlistQueue(caller, gameId),
  ]);
  if (row === undefined || row.club_id !== caller.clubId) {
    return undefined;
  }
  const view = toView(row, name(row));
  const holders = openSpots(row).flatMap((spot) => {
    const holder = holderOf(spot);
    return holder === undefined
      ? []
      : [{ slotNo: spot.slot_no, role: spot.role, ...holder }];
  });
  const members = await ownerMembers(
    row.club_id,
    holders.map((holder) => holder.personId),
  );
  const bookings = holders.map((holder): OwnerBooking => {
    const member = members.get(holder.personId);
    return {
      bookingId: holder.bookingId,
      slotNo: holder.slotNo,
      role: oneOf(ROLES, holder.role),
      name: member?.name ?? "",
      walkUp: member?.walkUp === true,
      last4: member?.phone === undefined ? undefined : lastFour(member.phone),
      mayMarkLate: mayMarkLate(holder, row.starts_at, new Date()),
      noShow: holder.noShow,
      isSelf: holder.personId === caller.personId,
    };
  });
  const names = new Map(bookings.map((booking) => [booking.slotNo, booking]));
  const afterKickoff =
    row.status === "open" && inMarkWindow(row.starts_at, new Date());

  return {
    ...view,
    spots: view.spots.map((spot) => {
      const booking = names.get(spot.slotNo);
      return booking === undefined
        ? spot
        : {
            ...spot,
            player: {
              name: booking.name,
              isYou: false,
              bookingId: booking.bookingId,
            },
          };
    }),
    bookings,
    waiting: queue.rows,
    offers: queue.offers,
    series:
      row.series_id === null
        ? undefined
        : { id: row.series_id, running: row.game_series?.stopped_at === null },
    canBook,
    canEdit,
    ended: gameEnd(row.starts_at, row.duration_minutes) <= new Date(),
    version: row.version,
    stoppedPriceSen: row.stopped_price_sen ?? undefined,
    canMark: canBook && afterKickoff,
    canStop: canEdit && holdsPower(caller, "payments") && afterKickoff,
  };
}

/**
 * Before kickoff, with free time over and no hold still running: a removal
 * may be a late drop (spec 0011, AC-8). Pure.
 */
export function mayMarkLate(
  booking: {
    readonly freeUntil: string;
    readonly holdUntil: string | undefined;
  },
  startsAt: string,
  now: Date,
): boolean {
  const at = now.getTime();
  return (
    at < new Date(startsAt).getTime() &&
    at >= new Date(booking.freeUntil).getTime() &&
    (booking.holdUntil === undefined ||
      new Date(booking.holdUntil).getTime() <= at)
  );
}

/** Name, kind and phone of members in the club, for the owner view. */
async function ownerMembers(
  clubId: string,
  personIds: readonly string[],
): Promise<
  ReadonlyMap<
    string,
    {
      readonly name: string;
      readonly walkUp: boolean;
      readonly phone: string | undefined;
    }
  >
> {
  if (personIds.length === 0) {
    return new Map();
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("club_members")
    .select("person_id, display_name, member_kind, people (phone)")
    .eq("club_id", clubId)
    .in("person_id", [...personIds]);
  if (error) {
    throw new Error(`games.owner_members_failed: ${error.code}`);
  }
  return new Map(
    data.map((row) => [
      row.person_id,
      {
        name: row.display_name,
        walkUp: row.member_kind === "walk_up",
        phone: row.people.phone ?? undefined,
      },
    ]),
  );
}
