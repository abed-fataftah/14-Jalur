import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Caller, PersonCaller } from "@/lib/auth/caller";

// Spec 0010: the waitlist reads. The admin client is mocked; what is checked
// is this side's work: rows turned into views, the one state a queue row
// shows, and who never reaches a read.

const rpc = vi.fn();
const rows = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => {
  // select, eq and single all end in the same mocked answer.
  const query = {
    select: () => query,
    eq: () => query,
    single: () => rows(),
    then: (done: (value: unknown) => unknown, failed: () => unknown) =>
      Promise.resolve(rows()).then(done, failed),
  };
  return {
    createSupabaseAdminClient: () => ({
      schema: () => ({ rpc }),
      from: () => query,
    }),
  };
});

const queries = await import("@/features/waitlist/queries");

const GAME = "00000000-0000-4000-8000-0000000000a1";
const ENTRY = "00000000-0000-4000-8000-0000000000e1";
const PERSON = "00000000-0000-4000-8000-0000000000c1";
const OFFER = "00000000-0000-4000-8000-0000000000f1";
const UNTIL = "2026-12-29T12:40:00+00:00";
const VISITOR: Caller = { kind: "visitor" };

function person(change: Partial<PersonCaller> = {}): PersonCaller {
  return {
    kind: "person",
    authUserId: "auth-1",
    personId: PERSON,
    memberId: "member-1",
    clubId: "club-1",
    displayName: "Someone",
    favouritePosition: "any",
    phone: undefined,
    locale: "en",
    role: "player",
    status: "active",
    powers: [],
    ...change,
  };
}

const view = {
  count: 2,
  entries: [{ rank: 1, name: "Ali", is_you: true }],
  my_rank: 1,
  can_join: false,
  cannot_join_reason: null,
  owed_sen: null,
  offer: { slot_no: 4, price_sen: 1500, expires_at: UNTIL, seconds_left: 90 },
  offered_slots: [4, 6],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("waitingState, the first that applies (AC-17)", () => {
  const all = {
    offered_until: UNTIL,
    reachable: false,
    owed_sen: 1500,
    last_offer: "undelivered",
  };

  it.each([
    [all, { kind: "offered", until: UNTIL }],
    [{ ...all, offered_until: null }, { kind: "noPhone" }],
    [
      { ...all, offered_until: null, reachable: true },
      { kind: "owes", owedSen: 1500 },
    ],
    [
      { ...all, offered_until: null, reachable: true, owed_sen: null },
      { kind: "messageFailed" },
    ],
    [
      {
        offered_until: null,
        reachable: true,
        owed_sen: null,
        last_offer: "lapsed",
      },
      { kind: "noAnswer" },
    ],
    [
      {
        offered_until: null,
        reachable: true,
        owed_sen: null,
        last_offer: "withdrawn",
      },
      undefined,
    ],
    [
      {
        offered_until: null,
        reachable: true,
        owed_sen: null,
        last_offer: null,
      },
      undefined,
    ],
  ])("%o shows %o", (row, state) => {
    expect(queries.waitingState(row)).toEqual(state);
  });
});

describe("getWaitlist (AC-27)", () => {
  it("turns the row into the view, empty values left undefined", async () => {
    rpc.mockResolvedValue({ data: view, error: null });

    expect(await queries.getWaitlist(person(), GAME)).toEqual({
      count: 2,
      entries: [{ rank: 1, name: "Ali", isYou: true }],
      myRank: 1,
      canJoin: false,
      cannotJoinReason: undefined,
      owedSen: undefined,
      offer: { slotNo: 4, priceSen: 1500, expiresAt: UNTIL, secondsLeft: 90 },
      offeredSlots: [4, 6],
    });
  });

  it("reads as nobody for a visitor", async () => {
    rpc.mockResolvedValue({ data: view, error: null });

    await queries.getWaitlist(VISITOR, GAME);

    expect(rpc).toHaveBeenCalledWith("system_waitlist_view", {
      viewer_person_id: null,
      game_id: GAME,
    });
  });

  it("is empty for a game that does not exist, and throws when the read fails", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await queries.getWaitlist(VISITOR, GAME)).toMatchObject({
      count: 0,
      canJoin: false,
    });

    rpc.mockResolvedValueOnce({ data: null, error: { code: "57P01" } });
    await expect(queries.getWaitlist(VISITOR, GAME)).rejects.toThrow("57P01");
  });
});

describe("getWaitlistQueue (AC-17)", () => {
  it("gives the rows and offers, and nothing to someone Postgres refuses", async () => {
    rpc.mockResolvedValueOnce({
      data: {
        rows: [
          {
            entry_id: ENTRY,
            person_id: PERSON,
            rank: 1,
            name: "Ali",
            last4: null,
            walk_up: null,
            offered_until: UNTIL,
            reachable: true,
            owed_sen: null,
            last_offer: "live",
          },
        ],
        offers: [
          { slot_no: 4, offer_id: OFFER, person_id: PERSON, name: "Ali" },
        ],
      },
      error: null,
    });

    expect(await queries.getWaitlistQueue(person(), GAME)).toEqual({
      rows: [
        {
          entryId: ENTRY,
          personId: PERSON,
          rank: 1,
          name: "Ali",
          last4: undefined,
          walkUp: false,
          state: { kind: "offered", until: UNTIL },
        },
      ],
      offers: [{ slotNo: 4, offerId: OFFER, personId: PERSON, name: "Ali" }],
    });

    rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await queries.getWaitlistQueue(person(), GAME)).toEqual({
      rows: [],
      offers: [],
    });
  });

  it("never reads for a visitor", async () => {
    expect(await queries.getWaitlistQueue(VISITOR, GAME)).toEqual({
      rows: [],
      offers: [],
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("listMyWaiting, the chips on the games list (AC-27)", () => {
  it("says offered only while an offer is live", async () => {
    rows.mockReturnValue({
      data: [
        { game_id: "g1", waitlist_offers: [] },
        { game_id: "g2", waitlist_offers: [{ status: "lapsed" }] },
        {
          game_id: "g3",
          waitlist_offers: [{ status: "lapsed" }, { status: "live" }],
        },
      ],
      error: null,
    });

    expect(Object.fromEntries(await queries.listMyWaiting(person()))).toEqual({
      g1: "waiting",
      g2: "waiting",
      g3: "offered",
    });
  });

  it("never reads for a visitor", async () => {
    expect((await queries.listMyWaiting(VISITOR)).size).toBe(0);
    expect(rows).not.toHaveBeenCalled();
  });
});

describe("waitlistSettings (AC-25)", () => {
  it("gives the owner both settings", async () => {
    rows.mockReturnValue({
      data: { offer_minutes: 60, rush_hours: 6 },
      error: null,
    });

    expect(await queries.waitlistSettings(person({ role: "owner" }))).toEqual({
      offerMinutes: 60,
      rushHours: 6,
    });
  });

  it.each([
    ["a visitor", VISITOR],
    ["a player", person()],
    ["a helper", person({ role: "helper", powers: ["games", "bookings"] })],
    ["a blocked owner row", person({ role: "owner", status: "blocked" })],
  ])("reads nothing for %s", async (_, caller) => {
    expect(await queries.waitlistSettings(caller)).toBeUndefined();
    expect(rows).not.toHaveBeenCalled();
  });
});
