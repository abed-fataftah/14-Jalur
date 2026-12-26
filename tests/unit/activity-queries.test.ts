import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonCaller } from "@/lib/auth/caller";

// Spec 0007: the record's read helpers. The database is the boundary, so the
// admin client is mocked. What is checked is this side's work: the read's
// rows turned into entries (AC-4, AC-11, AC-13, AC-15), one extra row turned
// into "Show more" (AC-4), a visitor never reaching the read, and the areas
// the feed's filter offers (AC-3).

const rpc = vi.fn();
const maybeSingle = vi.fn();
const eqCalls: [string, string][] = [];

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    schema: () => ({ rpc }),
    from: () => {
      const chain = {
        select: () => chain,
        eq: (column: string, value: string) => {
          eqCalls.push([column, value]);
          return chain;
        },
        maybeSingle,
      };
      return chain;
    },
  }),
}));

const {
  ACTIVITY_PAGE_SIZE,
  activityActorName,
  listActivity,
  readableAreas,
  toActivityEntry,
} = await import("@/features/activity/queries");

const CLUB = "00000000-0000-4000-8000-000000000014";
const OWNER = "00000000-0000-4000-8000-0000000000a1";
const PLAYER = "00000000-0000-4000-8000-0000000000a2";
const GAME = "00000000-0000-4000-8000-0000000000b1";

function caller(overrides: Partial<PersonCaller> = {}): PersonCaller {
  return {
    kind: "person",
    authUserId: "auth-1",
    personId: OWNER,
    memberId: "member-1",
    clubId: CLUB,
    displayName: "Owner",
    favouritePosition: "any",
    phone: undefined,
    locale: "en",
    role: "owner",
    status: "active",
    powers: [],
    ...overrides,
  } as PersonCaller;
}

type Row = Parameters<typeof toActivityEntry>[0];

/** A read row as app.list_activity returns it, a removal by default. */
function row(overrides: Partial<Row> = {}): Row {
  return {
    id: "00000000-0000-4000-8000-0000000000e1",
    created_at: "2026-12-26T10:00:00.123456+00:00",
    action: "booking_ended",
    area: "bookings",
    actor_kind: "person",
    actor_name: "Owner",
    game_id: GAME,
    game_starts_at: "2026-12-30T13:00:00+00:00",
    game_field_name: "Seed Field",
    people: [{ person_id: PLAYER, display_name: "Player", last4: "6702" }],
    before: { slot_no: 4 },
    after: { status: "removed" },
    reason: null,
    original: null,
    undone: null,
    imported: false,
    can_undo: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  eqCalls.length = 0;
});

describe("toActivityEntry (AC-4)", () => {
  it("turns a read row into an entry with its game, people and change", () => {
    expect(toActivityEntry(row())).toEqual({
      id: "00000000-0000-4000-8000-0000000000e1",
      createdAt: "2026-12-26T10:00:00.123456+00:00",
      action: "booking_ended",
      area: "bookings",
      actor: { kind: "person", name: "Owner" },
      game: {
        id: GAME,
        startsAt: "2026-12-30T13:00:00+00:00",
        fieldName: "Seed Field",
      },
      people: [{ personId: PLAYER, name: "Player", last4: "6702" }],
      change: { action: "booking_ended", slotNo: 4, status: "removed" },
      reason: undefined,
      undone: undefined,
      imported: false,
      canUndo: true,
      needsReason: false,
    });
  });

  it("reads a system actor and a before records began actor", () => {
    expect(
      toActivityEntry(row({ actor_kind: "system", actor_name: null })).actor,
    ).toEqual({ kind: "system" });
    expect(
      toActivityEntry(row({ actor_kind: "unknown", actor_name: null })).actor,
    ).toEqual({ kind: "unknown" });
  });

  it("keeps a person actor whose name can't be read", () => {
    expect(toActivityEntry(row({ actor_name: null })).actor).toEqual({
      kind: "person",
      name: undefined,
    });
  });

  it("leaves the game out when the row has none", () => {
    expect(
      toActivityEntry(
        row({ game_id: null, game_starts_at: null, game_field_name: null }),
      ).game,
    ).toBeUndefined();
  });

  it("drops people with no id and reads empty names and digits as missing", () => {
    const entry = toActivityEntry(
      row({
        people: [
          { person_id: PLAYER, display_name: "", last4: null },
          { display_name: "No id" },
          "junk",
        ],
      }),
    );

    expect(entry.people).toEqual([
      { personId: PLAYER, name: undefined, last4: undefined },
    ]);
  });

  it("reads people that are not a list as nobody", () => {
    expect(toActivityEntry(row({ people: null })).people).toEqual([]);
  });

  it("shows who undid a row and when (AC-11)", () => {
    const entry = toActivityEntry(
      row({
        undone: {
          id: "u1",
          actor_name: "Owner",
          created_at: "2026-12-26T11:00:00+00:00",
        },
        can_undo: false,
      }),
    );

    expect(entry.undone).toEqual({
      byName: "Owner",
      at: "2026-12-26T11:00:00+00:00",
    });
    expect(entry.canUndo).toBe(false);
  });

  it("reads an undo row from its original's action and shapes (AC-4)", () => {
    const entry = toActivityEntry(
      row({
        action: "undo",
        before: { booking_id: "b", status: "removed" },
        after: { slot_no: 4, status: "active" },
        original: {
          action: "booking_ended",
          before: { slot_no: 4 },
          after: { status: "removed" },
          people: [],
        },
        can_undo: false,
      }),
    );

    expect(entry.change).toEqual({
      action: "undo",
      original: { action: "booking_ended", slotNo: 4, status: "removed" },
    });
  });

  it("parses an imported row with its imported shape (AC-13)", () => {
    const entry = toActivityEntry(
      row({ before: {}, imported: true, can_undo: false }),
    );

    expect(entry.imported).toBe(true);
    expect(entry.change).toEqual({
      action: "booking_ended",
      slotNo: undefined,
      status: "removed",
    });
  });

  it("gives a row whose shape does not parse no change, so it shows the fallback (AC-15)", () => {
    expect(toActivityEntry(row({ before: {} })).change).toBeUndefined();
  });

  it("carries the reason and asks for one on money rows (AC-8)", () => {
    const entry = toActivityEntry(
      row({
        action: "charge_added",
        area: "payments",
        before: {},
        after: {
          amount_sen: 700,
          pot: "social",
          kind: "adjustment",
          person_id: PLAYER,
          payer_person_id: PLAYER,
        },
        reason: "wrong amount",
      }),
    );

    expect(entry.reason).toBe("wrong amount");
    expect(entry.needsReason).toBe(true);
  });

  it("fails loudly on an action or area the app does not know", () => {
    expect(() => toActivityEntry(row({ action: "teleported" }))).toThrow(
      "activity.unexpected_action",
    );
    expect(() => toActivityEntry(row({ area: "team" }))).toThrow(
      "activity.unexpected_area",
    );
  });
});

describe("listActivity (AC-3, AC-4, AC-5)", () => {
  function rows(count: number): Row[] {
    return Array.from({ length: count }, (_, index) =>
      row({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        created_at: `2026-12-26T10:00:${String(59 - (index % 60)).padStart(2, "0")}+00:00`,
      }),
    );
  }

  it("never reads for a visitor", async () => {
    const page = await listActivity(
      { kind: "visitor" },
      { gameId: GAME },
      undefined,
    );

    expect(page).toEqual({ rows: [], nextCursor: undefined });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("asks for one page with the caller as viewer and the filters as sent", async () => {
    rpc.mockResolvedValue({ data: [], error: null });

    await listActivity(
      caller(),
      { gameId: GAME, area: "bookings", actor: "system" },
      { createdAt: "2026-12-26T10:00:00+00:00", id: OWNER },
    );

    expect(rpc).toHaveBeenCalledWith("system_list_activity", {
      viewer_person_id: OWNER,
      club_id: CLUB,
      game_id: GAME,
      family_person_id: undefined,
      area: "bookings",
      actor_filter: "system",
      after_created_at: "2026-12-26T10:00:00+00:00",
      after_id: OWNER,
      max_rows: ACTIVITY_PAGE_SIZE,
    });
  });

  it("offers Show more only when the read returned one row past the page", async () => {
    const read = rows(ACTIVITY_PAGE_SIZE + 1);
    rpc.mockResolvedValue({ data: read, error: null });

    const page = await listActivity(caller(), {}, undefined);

    expect(page.rows).toHaveLength(ACTIVITY_PAGE_SIZE);
    const last = read[ACTIVITY_PAGE_SIZE - 1];
    expect(page.nextCursor).toEqual({
      createdAt: last?.created_at,
      id: last?.id,
    });
  });

  it("offers no Show more on a page that is exactly full", async () => {
    rpc.mockResolvedValue({ data: rows(ACTIVITY_PAGE_SIZE), error: null });

    const page = await listActivity(caller(), {}, undefined);

    expect(page.rows).toHaveLength(ACTIVITY_PAGE_SIZE);
    expect(page.nextCursor).toBeUndefined();
  });

  it("gives an empty page when the record is empty", async () => {
    rpc.mockResolvedValue({ data: [], error: null });

    expect(await listActivity(caller(), {}, undefined)).toEqual({
      rows: [],
      nextCursor: undefined,
    });
  });

  it("throws on a read error, naming only the code", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "permission denied for +60123456702" },
    });

    const read = listActivity(caller(), {}, undefined);

    await expect(read).rejects.toThrow("activity.list_failed: 42501");
    await expect(read).rejects.not.toThrow("+60123456702");
  });
});

describe("readableAreas (AC-3)", () => {
  it("gives the owner every area, owner included", () => {
    expect(readableAreas(caller())).toEqual([
      "bookings",
      "games",
      "payments",
      "cash",
      "players",
      "owner",
    ]);
  });

  it("gives a helper the areas of their live powers, never owner or team", () => {
    expect(
      readableAreas(
        caller({ role: "helper", powers: ["cash", "bookings", "team"] }),
      ),
    ).toEqual(["bookings", "cash"]);
  });

  it("gives a helper with no powers nothing", () => {
    expect(readableAreas(caller({ role: "helper", powers: [] }))).toEqual([]);
  });

  it("gives a player nothing", () => {
    expect(readableAreas(caller({ role: "player" }))).toEqual([]);
  });

  it("gives a blocked owner or helper nothing", () => {
    expect(readableAreas(caller({ status: "blocked" }))).toEqual([]);
    expect(
      readableAreas(
        caller({ role: "helper", powers: ["bookings"], status: "blocked" }),
      ),
    ).toEqual([]);
  });
});

describe("activityActorName (AC-4)", () => {
  it("reads the picked person's name in the caller's club", async () => {
    maybeSingle.mockResolvedValue({
      data: { display_name: "Player" },
      error: null,
    });

    expect(await activityActorName(caller(), PLAYER)).toBe("Player");
    expect(eqCalls).toEqual([
      ["club_id", CLUB],
      ["person_id", PLAYER],
    ]);
  });

  it("gives undefined for someone not in the club", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });

    expect(await activityActorName(caller(), PLAYER)).toBeUndefined();
  });

  it.each([
    ["a visitor", { kind: "visitor" } as const],
    ["a player", caller({ role: "player" })],
    ["a blocked helper", caller({ role: "helper", status: "blocked" })],
  ])("never reads a name for %s", async (_label, who) => {
    expect(await activityActorName(who, PLAYER)).toBeUndefined();
    expect(maybeSingle).not.toHaveBeenCalled();
  });

  it("throws on a read error", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: { code: "500" } });

    await expect(activityActorName(caller(), PLAYER)).rejects.toThrow(
      "activity.actor_name_failed: 500",
    );
  });
});
