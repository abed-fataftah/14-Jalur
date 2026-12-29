import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPerson, newSignedInPerson, uniqueName } from "./accounts";
import { activityRow, databaseClient, newHelper, undo } from "./activity";
import { systemClient, visitorClient } from "./clients";
import { expectRefused, must, newClub, randomPhone, rid } from "./fixtures";
import { moveKickoff, noticesOf, onlyNotice } from "./notices";
import {
  addWaiting,
  adminBook,
  bookSpot,
  bookingOn,
  entryStatus,
  freeSlot,
  fullGame,
  inGame,
  join,
  leaveQueue,
  liveOffers,
  offersOf,
  onlyOffer,
  oweOldGame,
  queueOf,
  runOut,
  setOfferMessage,
  signedInWaiter,
  sweep,
  toldOf,
  viewFor,
  waiter,
  type FullGame,
} from "./waitlist";

// Spec 0010, the queue itself: joining and leaving (AC-1, AC-2), what each
// viewer may see (AC-3, AC-5, AC-27), and the owner's tools, undo and
// settings (AC-17 to AC-21, AC-24, AC-25), all through the api wrappers.

const system = systemClient();
const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

const past = () => new Date(Date.now() - 60_000);

function move(game: FullGame, entryId: string, beforeEntryId?: string) {
  return game.owner.client.schema("api").rpc("admin_move_waiting", {
    request_id: rid(),
    entry_id: entryId,
    before_entry_id: beforeEntryId,
  });
}

function remove(game: FullGame, entryId: string) {
  return game.owner.client
    .schema("api")
    .rpc("admin_remove_waiting", { request_id: rid(), entry_id: entryId });
}

async function removed(game: FullGame, entryId: string): Promise<string> {
  return (must(await remove(game, entryId)) as { activity_id: string })
    .activity_id;
}

async function cancel(game: FullGame): Promise<void> {
  must(
    await game.owner.client.schema("api").rpc("cancel_game", {
      request_id: rid(),
      game_id: game.gameId,
      stop_series: false,
    }),
  );
}

describe("joining (AC-1)", () => {
  it("puts players last, in the order they joined, at no cost", async () => {
    const game = await fullGame(db);
    const first = await signedInWaiter(game);
    const second = await signedInWaiter(game);

    expect(await queueOf(db, game.gameId)).toEqual([
      first.personId,
      second.personId,
    ]);
    const charges = await db.query(
      "select 1 from public.charges where payer_person_id = $1",
      [first.personId],
    );
    expect(charges.rowCount).toBe(0);
  });

  it("joins once when the same request is sent twice", async () => {
    const game = await fullGame(db);
    const player = await newSignedInPerson(game.clubId);
    const requestId = rid();

    const first = must(await join(player.client, game.gameId, requestId));
    const again = must(await join(player.client, game.gameId, requestId));

    expect(again).toEqual(first);
    expect(await queueOf(db, game.gameId)).toEqual([player.personId]);
  });

  it("refuses a second place in the same game", async () => {
    const game = await fullGame(db);
    const player = await signedInWaiter(game);

    expectRefused(await join(player.client, game.gameId), "already_waiting");
  });

  it("refuses a player who can simply book, or already has", async () => {
    const game = await fullGame(db);
    const player = await newSignedInPerson(game.clubId);
    await freeSlot(db, game, 2);

    expectRefused(await join(player.client, game.gameId), "spot_free");
    must(await bookSpot(player.client, game.gameId, 2));
    expectRefused(await join(player.client, game.gameId), "already_booked");
  });

  it("lets a player join when the only free spot is held for keepers, but not a keeper", async () => {
    const game = await fullGame(db, { positionsMatter: true });
    const player = await newSignedInPerson(game.clubId);
    const keeper = await newSignedInPerson(game.clubId);
    await db.query(
      "update public.club_members set favourite_position = 'keeper' where id = $1",
      [keeper.memberId],
    );
    await freeSlot(db, game, 1);

    must(await join(player.client, game.gameId));
    expectRefused(await join(keeper.client, game.gameId), "spot_free");
  });

  it("refuses a player blocked for an old unpaid game", async () => {
    const game = await fullGame(db);
    const player = await newSignedInPerson(game.clubId);
    await oweOldGame(db, game, player.personId);

    expectRefused(await join(player.client, game.gameId), "payment_overdue");
  });

  it("refuses a blocked member, and someone who is not in the club", async () => {
    const game = await fullGame(db);
    const blocked = await newSignedInPerson(game.clubId, { status: "blocked" });
    const stranger = await newSignedInPerson(await newClub());

    expectRefused(await join(blocked.client, game.gameId), "member_blocked");
    expect((await join(stranger.client, game.gameId)).error).not.toBeNull();
    expect(await queueOf(db, game.gameId)).toEqual([]);
  });

  it("refuses a priced game when the person who pays is not in the club", async () => {
    const game = await fullGame(db);
    const outside = await newPerson(await newClub(), { signedIn: false });
    const player = await newSignedInPerson(game.clubId, {
      responsiblePersonId: outside.personId,
    });

    expectRefused(await join(player.client, game.gameId), "payer_not_a_member");
  });

  it("refuses a cancelled game and one that started", async () => {
    const cancelled = await fullGame(db);
    const started = await fullGame(db);
    const one = await newSignedInPerson(cancelled.clubId);
    const two = await newSignedInPerson(started.clubId);
    await cancel(cancelled);
    await moveKickoff(db, started.gameId, past());

    expectRefused(await join(one.client, cancelled.gameId), "game_not_open");
    expectRefused(await join(two.client, started.gameId), "game_started");
  });

  it("is closed to a visitor, and so are the queue tables", async () => {
    const game = await fullGame(db);
    const player = await signedInWaiter(game);

    expect((await join(visitorClient(), game.gameId)).error).not.toBeNull();
    for (const client of [visitorClient(), player.client]) {
      for (const table of ["waitlist_entries", "waitlist_offers"] as const) {
        const read = await client.from(table).select("id");
        expect(read.data ?? []).toEqual([]);
      }
    }
  });
});

describe("leaving (AC-2)", () => {
  it("ends the place as left, and the player can join again at the back", async () => {
    const game = await fullGame(db);
    const first = await signedInWaiter(game);
    const second = await waiter(game);

    must(await leaveQueue(first.client, game.gameId));
    expect(await entryStatus(db, first.entryId)).toBe("left");
    must(await join(first.client, game.gameId));

    expect(await queueOf(db, game.gameId)).toEqual([
      second.personId,
      first.personId,
    ]);
  });

  it("refuses someone who is not waiting, and anyone after kickoff", async () => {
    const game = await fullGame(db);
    const player = await signedInWaiter(game);
    const other = await newSignedInPerson(game.clubId);

    expectRefused(await leaveQueue(other.client, game.gameId), "not_waiting");
    // Close enough to kickoff that no minute tick has closed the queue yet.
    const result = await inGame(db, game.gameId, async () => {
      await db.query(
        "update public.games set starts_at = now() - interval '1 second' where id = $1",
        [game.gameId],
      );
      return db
        .query(
          "select app.leave_waitlist(row('person', $1::uuid)::app.actor, $2, $3)",
          [player.personId, rid(), game.gameId],
        )
        .then(
          () => "left",
          (error: Error) => error.message,
        );
    });
    expect(result).toBe("game_started");
  });
});

describe("what each viewer sees (AC-3, AC-5, AC-27)", () => {
  it("shows an active member the names in order and their own number", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await signedInWaiter(game);

    const view = await viewFor(game.gameId, second.personId);

    expect(view).toMatchObject({ count: 2, my_rank: 2, can_join: false });
    expect(view.entries).toEqual([
      { rank: 1, name: first.displayName, is_you: false },
      { rank: 2, name: second.displayName, is_you: true },
    ]);
  });

  it("shows a visitor and a person from elsewhere the count only", async () => {
    const game = await fullGame(db);
    const waiting = await waiter(game);
    const stranger = await newPerson(await newClub(), { signedIn: false });

    for (const viewer of [null, stranger.personId]) {
      const view = await viewFor(game.gameId, viewer);
      expect(view).toMatchObject({ count: 1, entries: [], can_join: true });
      expect(JSON.stringify(view)).not.toContain(waiting.displayName);
    }
  });

  it("lets a visitor join a full game with an empty queue, not one with a free spot", async () => {
    const game = await fullGame(db);

    expect(await viewFor(game.gameId, null)).toMatchObject({
      count: 0,
      can_join: true,
    });
    await freeSlot(db, game, 2);
    expect(await viewFor(game.gameId, null)).toMatchObject({
      can_join: false,
      cannot_join_reason: "spot_free",
    });
  });

  it("shows the holder their offer with the spot's own price, and others only that the spot is held", async () => {
    const game = await fullGame(db);
    const holder = await waiter(game);
    const other = await waiter(game);
    await db.query(
      "update public.spots set price_sen = 900 where game_id = $1 and slot_no = 2",
      [game.gameId],
    );
    await freeSlot(db, game, 2);
    const stored = await onlyOffer(db, game.gameId);

    const mine = await viewFor(game.gameId, holder.personId);
    const theirs = await viewFor(game.gameId, other.personId);

    expect(mine.offer).toMatchObject({ slot_no: 2, price_sen: 900 });
    expect(new Date(mine.offer?.expires_at ?? 0)).toEqual(stored.expires_at);
    expect(mine.offer?.seconds_left).toBeGreaterThan(0);
    expect(theirs.offer).toBeNull();
    expect(theirs.offered_slots).toEqual([2]);
  });

  it("tells a player with an old unpaid game what they owe, and a blocked member why", async () => {
    const game = await fullGame(db);
    const owing = await newPerson(game.clubId, { signedIn: false });
    await oweOldGame(db, game, owing.personId);
    const blocked = await newPerson(game.clubId, {
      signedIn: false,
      status: "blocked",
    });

    expect(await viewFor(game.gameId, owing.personId)).toMatchObject({
      can_join: false,
      cannot_join_reason: "payment_overdue",
      owed_sen: 1500,
    });
    expect(await viewFor(game.gameId, blocked.personId)).toMatchObject({
      can_join: false,
      cannot_join_reason: "member_blocked",
    });
  });
});

type QueueRow = {
  readonly person_id: string;
  readonly rank: number;
  readonly last4: string | null;
  readonly walk_up: boolean;
  readonly offered_until: string | null;
  readonly reachable: boolean;
  readonly owed_sen: number | null;
  readonly last_offer: string | null;
};

describe("the owner's queue (AC-17)", () => {
  const read = async (gameId: string, viewer: string) =>
    must(
      await system.schema("api").rpc("system_waitlist_queue", {
        viewer_person_id: viewer,
        game_id: gameId,
      }),
    ) as unknown as {
      readonly rows: readonly QueueRow[];
      readonly offers: readonly Record<string, unknown>[];
    };

  it("gives each row what its state needs, and who a spot is held for", async () => {
    const game = await fullGame(db);
    const offered = await waiter(game, { kind: "walk_up" });
    const noPhone = await waiter(game, { phone: null });
    const owing = await waiter(game);
    await oweOldGame(db, game, owing.personId);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);

    const queue = await read(game.gameId, game.owner.personId);

    expect(queue.rows.map((row) => [row.rank, row.person_id])).toEqual([
      [1, offered.personId],
      [2, noPhone.personId],
      [3, owing.personId],
    ]);
    expect(queue.rows[0]).toMatchObject({
      walk_up: true,
      last4: offered.phone?.slice(-4),
      reachable: true,
    });
    expect(new Date(queue.rows[0]?.offered_until ?? 0)).toEqual(
      offer.expires_at,
    );
    expect(queue.rows[1]).toMatchObject({ reachable: false, last4: null });
    expect(queue.rows[2]).toMatchObject({ owed_sen: 1500 });
    expect(queue.offers).toEqual([
      {
        slot_no: 2,
        offer_id: offer.id,
        person_id: offered.personId,
        name: offered.displayName,
      },
    ]);
  });

  it.each([
    ["sent", "lapsed"],
    ["failed", "undelivered"],
  ])(
    "says how the newest offer ended when its message was %s",
    async (message, ended) => {
      const game = await fullGame(db);
      await waiter(game);
      await freeSlot(db, game, 2);
      const offer = await onlyOffer(db, game.gameId);

      const last = await inGame(db, game.gameId, async () => {
        await runOut(db, offer.id);
        await setOfferMessage(db, offer.id, message);
        await sweep(db);
        const result = await db.query<{ queue: { rows: QueueRow[] } }>(
          "select app.waitlist_queue($1, $2) as queue",
          [game.owner.personId, game.gameId],
        );
        return result.rows[0]?.queue.rows[0]?.last_offer;
      });

      expect(last).toBe(ended);
    },
  );

  it("opens to helpers with games or bookings, and to nobody else", async () => {
    const game = await fullGame(db);
    await waiter(game);
    const viewers = {
      games: await newHelper(db, game.clubId, ["games"]),
      bookings: await newHelper(db, game.clubId, ["bookings"]),
      payments: await newHelper(db, game.clubId, ["payments"]),
      player: await newSignedInPerson(game.clubId),
    };
    const sees = async (personId: string) =>
      (
        await system.schema("api").rpc("system_waitlist_queue", {
          viewer_person_id: personId,
          game_id: game.gameId,
        })
      ).data !== null;

    expect({
      games: await sees(viewers.games.personId),
      bookings: await sees(viewers.bookings.personId),
      payments: await sees(viewers.payments.personId),
      player: await sees(viewers.player.personId),
    }).toEqual({ games: true, bookings: true, payments: false, player: false });
  });

  it("lets only the bookings power change it", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    const helper = await newHelper(db, game.clubId, ["games"]);
    const player = await newSignedInPerson(game.clubId);

    for (const { client } of [helper, player]) {
      const api = client.schema("api");
      expectRefused(
        await addWaiting(client, game.gameId, { walk_up_name: "Nobody" }),
        "not_allowed",
      );
      expectRefused(
        await api.rpc("admin_move_waiting", {
          request_id: rid(),
          entry_id: second.entryId,
          before_entry_id: first.entryId,
        }),
        "not_allowed",
      );
      expectRefused(
        await api.rpc("admin_remove_waiting", {
          request_id: rid(),
          entry_id: first.entryId,
        }),
        "not_allowed",
      );
    }
    expect(await queueOf(db, game.gameId)).toEqual([
      first.personId,
      second.personId,
    ]);

    const booker = await newHelper(db, game.clubId, ["bookings"]);
    must(
      await booker.client.schema("api").rpc("admin_remove_waiting", {
        request_id: rid(),
        entry_id: first.entryId,
      }),
    );
  });
});

describe("reordering (AC-18)", () => {
  it("moves someone in front of another, or last, and records both numbers", async () => {
    const game = await fullGame(db);
    const a = await waiter(game);
    const b = await waiter(game);
    const c = await waiter(game);

    const moved = must(await move(game, c.entryId, a.entryId)) as {
      activity_id: string;
    };
    expect(await queueOf(db, game.gameId)).toEqual([
      c.personId,
      a.personId,
      b.personId,
    ]);
    expect(await activityRow(db, moved.activity_id)).toMatchObject({
      before: { entry_id: c.entryId, rank: 3 },
      after: { rank: 1 },
    });

    must(await move(game, c.entryId));
    expect(await queueOf(db, game.gameId)).toEqual([
      a.personId,
      b.personId,
      c.personId,
    ]);
  });

  it("does not touch an offer that is out", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    await freeSlot(db, game, 2);

    must(await move(game, second.entryId, first.entryId));

    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: first.personId, slotNo: 2 },
    ]);
  });

  it("writes nothing when they are already there", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);

    expect(must(await move(game, first.entryId, second.entryId))).toEqual({
      activity_id: null,
    });
  });

  it("refuses a place in front of someone who no longer waits", async () => {
    const game = await fullGame(db);
    const gone = await waiter(game);
    const second = await waiter(game);
    await removed(game, gone.entryId);

    expectRefused(
      await move(game, second.entryId, gone.entryId),
      "not_waiting",
    );
    expectRefused(await move(game, gone.entryId), "not_waiting");
  });
});

describe("adding someone (AC-19)", () => {
  it("adds a new walk up last, and finds an existing person by phone", async () => {
    const game = await fullGame(db);
    const known = await newPerson(game.clubId, { signedIn: false });
    const walkUp = must(
      await addWaiting(game.owner.client, game.gameId, {
        walk_up_name: uniqueName("Walkup"),
        walk_up_phone: randomPhone(),
      }),
    ) as { person_id: string; existing_person: boolean };

    const found = must(
      await addWaiting(game.owner.client, game.gameId, {
        walk_up_name: "Someone",
        walk_up_phone: known.phone,
      }),
    ) as { person_id: string; existing_person: boolean };

    expect(walkUp.existing_person).toBe(false);
    expect(found).toMatchObject({
      person_id: known.personId,
      existing_person: true,
    });
    expect(await queueOf(db, game.gameId)).toEqual([
      walkUp.person_id,
      known.personId,
    ]);
  });

  it("adds a person with an old unpaid game, whom a player join would refuse", async () => {
    const game = await fullGame(db);
    const owing = await newPerson(game.clubId, { signedIn: false });
    await oweOldGame(db, game, owing.personId);

    must(
      await addWaiting(game.owner.client, game.gameId, {
        person_id: owing.personId,
      }),
    );
    expect(await queueOf(db, game.gameId)).toEqual([owing.personId]);
  });

  it("refuses when they could book, already wait, or already play", async () => {
    const game = await fullGame(db);
    const waiting = await waiter(game);
    const playing = await newPerson(game.clubId, { signedIn: false });
    const add = (personId: string) =>
      addWaiting(game.owner.client, game.gameId, { person_id: personId });

    expectRefused(await add(waiting.personId), "already_waiting");
    await removed(game, waiting.entryId);
    await freeSlot(db, game, 2);
    expectRefused(await add(waiting.personId), "spot_free");
    must(await adminBook(game.owner.client, game.gameId, 2, playing.personId));
    expectRefused(await add(playing.personId), "already_booked");
  });
});

describe("removing someone and undoing it (AC-20, AC-24)", () => {
  it("tells the person, and passes a spot held for them to the next", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    await freeSlot(db, game, 2);

    await removed(game, first.entryId);

    expect(await entryStatus(db, first.entryId)).toBe("removed");
    expect(
      (await onlyNotice(db, game.clubId, "waitlist_removed")).person_id,
    ).toBe(first.personId);
    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: second.personId, slotNo: 2 },
    ]);
  });

  it("puts them back in front of whoever was next, and the message is not sent", async () => {
    const game = await fullGame(db);
    const a = await waiter(game);
    const b = await waiter(game);
    const c = await waiter(game);
    const activityId = await removed(game, b.entryId);
    // The one behind moves to the front meanwhile.
    must(await move(game, c.entryId, a.entryId));

    must(await undo(game.owner.client, activityId));

    expect(await queueOf(db, game.gameId)).toEqual([
      b.personId,
      c.personId,
      a.personId,
    ]);
    const notices = await noticesOf(db, game.clubId, "waitlist_removed");
    expect(notices.map((notice) => notice.whatsapp_status)).toEqual([
      "not_needed",
    ]);
  });

  it("gives them the same number when the next person is gone too", async () => {
    const game = await fullGame(db);
    const a = await waiter(game);
    const b = await waiter(game);
    const c = await waiter(game);
    const d = await waiter(game);
    const activityId = await removed(game, b.entryId);
    await removed(game, c.entryId);

    must(await undo(game.owner.client, activityId));

    expect(await queueOf(db, game.gameId)).toEqual([
      a.personId,
      b.personId,
      d.personId,
    ]);
  });

  it("refuses the undo once they wait again, play, or the game is off or started", async () => {
    const attempt = async (
      change: (
        game: FullGame,
        person: Awaited<ReturnType<typeof signedInWaiter>>,
      ) => Promise<unknown>,
    ) => {
      const game = await fullGame(db);
      const person = await signedInWaiter(game);
      const activityId = await removed(game, person.entryId);
      await change(game, person);
      return (await undo(game.owner.client, activityId)).error?.message;
    };

    expect([
      await attempt(async (game, person) =>
        must(await join(person.client, game.gameId)),
      ),
      await attempt(async (game, person) => {
        await freeSlot(db, game, 2);
        must(await bookSpot(person.client, game.gameId, 2));
      }),
      await attempt((game) => cancel(game)),
      await attempt((game) => moveKickoff(db, game.gameId, past())),
    ]).toEqual([
      "already_waiting",
      "already_booked",
      "game_not_open",
      "game_started",
    ]);
  });

  it("offers no undo for joining or moving", async () => {
    const game = await fullGame(db);
    const player = await newSignedInPerson(game.clubId);
    const joined = must(await join(player.client, game.gameId)) as {
      activity_id: string;
    };

    expectRefused(
      await undo(game.owner.client, joined.activity_id),
      "activity_not_undoable",
    );
  });
});

describe("using a spot that is offered (AC-21)", () => {
  it("asks first, then takes the offer back; that person keeps their place", async () => {
    const game = await fullGame(db);
    const holder = await waiter(game);
    const chosen = await waiter(game);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);
    const book = (offerId?: string) =>
      adminBook(game.owner.client, game.gameId, 2, chosen.personId, offerId);

    expectRefused(await book(), "spot_offered");
    // An offer that changed since the admin looked.
    expectRefused(await book(rid()), "spot_offered");
    must(await book(offer.id));

    expect(await entryStatus(db, chosen.entryId)).toBe("booked");
    expect(await entryStatus(db, holder.entryId)).toBe("waiting");
    expect((await offersOf(db, game.gameId)).map((o) => o.status)).toEqual([
      "withdrawn",
    ]);
  });

  it("tells the person whose offer is taken back when they had already heard of it", async () => {
    const game = await fullGame(db);
    const holder = await waiter(game);
    const chosen = await newPerson(game.clubId, { signedIn: false });
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);
    await setOfferMessage(db, offer.id, "sent");

    must(
      await adminBook(
        game.owner.client,
        game.gameId,
        2,
        chosen.personId,
        offer.id,
      ),
    );

    expect(await toldOf(db, game.clubId, "waitlist_withdrawn")).toEqual([
      holder.personId,
    ]);
  });

  it("asks the same before moving a player onto an offered spot", async () => {
    const game = await fullGame(db);
    const holder = await waiter(game);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);
    const bookingId = await bookingOn(db, game.gameId, 5);
    const moveTo = (offerId?: string) =>
      game.owner.client.schema("api").rpc("admin_move_booking", {
        request_id: rid(),
        booking_id: bookingId,
        slot_no: 2,
        expected_offer_id: offerId,
      });

    expectRefused(await moveTo(), "spot_offered");
    must(await moveTo(offer.id));

    expect(await bookingOn(db, game.gameId, 2)).toBe(bookingId);
    // The offer moves on to the spot the player left.
    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: holder.personId, slotNo: 5 },
    ]);
  });
});

describe("the club's settings (AC-25)", () => {
  const save = (
    client: FullGame["owner"]["client"],
    minutes: number,
    rush: number,
  ) =>
    client.schema("api").rpc("save_waitlist_settings", {
      request_id: rid(),
      offer_minutes: minutes,
      rush_hours: rush,
    });

  it("takes the limits themselves, refuses one past them, and only from the owner", async () => {
    const game = await fullGame(db);
    const helper = await newHelper(db, game.clubId, ["games", "bookings"]);
    const { client } = game.owner;

    must(await save(client, 15, 0));
    must(await save(client, 1440, 48));
    expectRefused(await save(client, 14, 6), "invalid_input");
    expectRefused(await save(client, 1441, 6), "invalid_input");
    expectRefused(await save(client, 60, -1), "invalid_input");
    expectRefused(await save(client, 60, 49), "invalid_input");
    expect((await save(helper.client, 60, 6)).error).not.toBeNull();

    const club = await db.query(
      "select offer_minutes, rush_hours from public.clubs where id = $1",
      [game.clubId],
    );
    expect(club.rows).toEqual([{ offer_minutes: 1440, rush_hours: 48 }]);
  });
});
