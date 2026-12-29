import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPerson, newSignedInPerson } from "./accounts";
import { clubWithOwner, databaseClient, undo } from "./activity";
import { expectRefused, must, newClub, randomPhone, rid } from "./fixtures";
import { editGame, moveKickoff, noticesOf, setQuietNow } from "./notices";
import {
  adminBook,
  bookSpot,
  bookingOn,
  entryStatus,
  freeSlot,
  fullGame,
  inGame,
  leaveQueue,
  liveOffers,
  offerMessage,
  offersOf,
  onlyOffer,
  oweOldGame,
  queueOf,
  runOut,
  setOfferMessage,
  signedInWaiter,
  startRush,
  sweep,
  toldOf,
  waiter,
} from "./waitlist";

// Spec 0010, how a freed spot finds its next player: offers (AC-4 to AC-9,
// AC-29), the rush window (AC-10, AC-11), booking from the waitlist (AC-16),
// and the news and undo around it (AC-22, AC-23). Writes go through the api
// wrappers; time passing is the real sweep inside a rolled back transaction.

const db = databaseClient();
const other = databaseClient();

beforeAll(async () => {
  await db.connect();
  await other.connect();
});

afterAll(async () => {
  await db.end();
  await other.end();
});

const hours = (n: number) => n * 3_600_000;

async function startOf(gameId: string): Promise<Date> {
  const result = await db.query<{ starts_at: Date }>(
    "select starts_at from public.games where id = $1",
    [gameId],
  );
  return result.rows[0]?.starts_at ?? new Date(0);
}

describe("every way a spot opens makes an offer (AC-4)", () => {
  it("offers the spot of a player who leaves, in the same save", async () => {
    const game = await fullGame(db);
    const player = await newSignedInPerson(game.clubId);
    await freeSlot(db, game, 4);
    must(await bookSpot(player.client, game.gameId, 4));
    const first = await waiter(game);

    must(
      await player.client
        .schema("api")
        .rpc("leave_game", { request_id: rid(), game_id: game.gameId }),
    );

    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: first.personId, slotNo: 4 },
    ]);
  });

  it("offers the spot of a player an admin removes, and messages only them", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    await waiter(game);

    await freeSlot(db, game, 5);

    const offer = await onlyOffer(db, game.gameId);
    expect(offer).toMatchObject({ person_id: first.personId, slot_no: 5 });
    const notices = await noticesOf(db, game.clubId, "waitlist_offer");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      person_id: first.personId,
      urgent: false,
      values: {
        slot_no: 5,
        price_sen: 1500,
        entry_id: first.entryId,
      },
    });
    expect(new Date(String(notices[0]?.values.expires_at))).toEqual(
      offer.expires_at,
    );
  });

  it("offers the spot an admin moves someone off, when the free one was held for keepers", async () => {
    const game = await fullGame(db, { positionsMatter: true });
    const first = await waiter(game);
    await freeSlot(db, game, 1);
    // Slot 1 is the keeper's, and nobody waiting is a keeper.
    expect(await liveOffers(db, game.gameId)).toEqual([]);

    must(
      await game.owner.client.schema("api").rpc("admin_move_booking", {
        request_id: rid(),
        booking_id: await bookingOn(db, game.gameId, 6),
        slot_no: 1,
      }),
    );

    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: first.personId, slotNo: 6 },
    ]);
  });

  it("offers the spot of a pay first hold that ran out", async () => {
    const game = await fullGame(db);
    await db.query(
      "update public.games set payment_timing = 'first', hold_minutes = 30 where id = $1",
      [game.gameId],
    );
    const late = await newSignedInPerson(game.clubId);
    await freeSlot(db, game, 3);
    must(await bookSpot(late.client, game.gameId, 3));
    const first = await waiter(game);
    const booking = await bookingOn(db, game.gameId, 3);

    const offers = await inGame(db, game.gameId, async () => {
      await db.query(
        "update public.bookings set hold_until = now() - interval '1 minute' where id = $1",
        [booking],
      );
      await db.query("select app.expire_hold(app.system_actor(), $1)", [
        booking,
      ]);
      return liveOffers(db, game.gameId);
    });

    expect(offers).toEqual([{ personId: first.personId, slotNo: 3 }]);
  });

  it("offers the spot of a booking that an undo ends", async () => {
    const game = await fullGame(db);
    const added = await newPerson(game.clubId, { signedIn: false });
    await freeSlot(db, game, 7);
    const placed = must(
      await adminBook(game.owner.client, game.gameId, 7, added.personId),
    ) as { activity_id: string };
    const first = await waiter(game);

    must(await undo(game.owner.client, placed.activity_id));

    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: first.personId, slotNo: 7 },
    ]);
  });

  it("offers each spot a higher player limit opens to a different person", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    const third = await waiter(game);

    await editGame(db, game.owner.client, game.gameId, { playerLimit: 16 });

    const offers = await liveOffers(db, game.gameId);
    expect(offers.map((offer) => offer.personId).toSorted()).toEqual(
      [first.personId, second.personId].toSorted(),
    );
    expect(await queueOf(db, game.gameId)).toContain(third.personId);
  });

  it("offers a keeper spot to everyone once keeper spots open", async () => {
    const game = await fullGame(db, { positionsMatter: true });
    const first = await waiter(game);
    await freeSlot(db, game, 1);
    const opens = (await startOf(game.gameId)).getTime() - hours(24);

    const [before, after] = await inGame(db, game.gameId, async () => {
      await sweep(db, new Date(opens - 60_000));
      const held = await liveOffers(db, game.gameId);
      await sweep(db, new Date(opens + 60_000));
      return [held, await liveOffers(db, game.gameId)] as const;
    });

    expect(before).toEqual([]);
    expect(after).toEqual([{ personId: first.personId, slotNo: 1 }]);
  });

  it("offers a held keeper spot to a waiting keeper ahead of the others", async () => {
    const game = await fullGame(db, { positionsMatter: true });
    await waiter(game);
    const keeper = await waiter(game);
    await db.query(
      "update public.club_members set favourite_position = 'keeper' where id = $1",
      [keeper.memberId],
    );

    await freeSlot(db, game, 1);

    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: keeper.personId, slotNo: 1 },
    ]);
  });
});

describe("who is skipped (AC-4)", () => {
  it("skips a blocked member, one with an old unpaid game and one with no phone, who all keep their place", async () => {
    const game = await fullGame(db);
    const blocked = await waiter(game);
    const owing = await waiter(game);
    const noPhone = await waiter(game, { phone: null });
    const next = await waiter(game);
    await db.query(
      "update public.club_members set status = 'blocked' where id = $1",
      [blocked.memberId],
    );
    await oweOldGame(db, game, owing.personId);

    await freeSlot(db, game, 2);

    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: next.personId, slotNo: 2 },
    ]);
    expect(await queueOf(db, game.gameId)).toEqual([
      blocked.personId,
      owing.personId,
      noPhone.personId,
      next.personId,
    ]);
  });

  it("skips someone whose payer is not in the club, and asks them when the spot is free of charge", async () => {
    const elsewhere = await newPerson(await newClub(), { signedIn: false });
    const managed = {
      kind: "managed",
      responsiblePersonId: elsewhere.personId,
    } as const;
    const priced = await fullGame(db);
    const free = await fullGame(db, { priceSen: 0 });
    await waiter(priced, managed);
    const child = await waiter(free, managed);

    await freeSlot(db, priced, 2);
    await freeSlot(db, free, 2);

    expect(await liveOffers(db, priced.gameId)).toEqual([]);
    expect(await liveOffers(db, free.gameId)).toEqual([
      { personId: child.personId, slotNo: 2 },
    ]);
  });

  it("reaches someone with no phone through the person responsible for them (AC-12)", async () => {
    const game = await fullGame(db);
    const parent = await newPerson(game.clubId, { signedIn: false });
    const child = await waiter(game, {
      kind: "managed",
      phone: null,
      responsiblePersonId: parent.personId,
    });

    await freeSlot(db, game, 2);

    expect((await onlyOffer(db, game.gameId)).person_id).toBe(child.personId);
    expect(await toldOf(db, game.clubId, "waitlist_offer")).toEqual([
      parent.personId,
    ]);
  });

  it("asks a skipped person later, when they can be reached while the spot is still open (AC-7)", async () => {
    const game = await fullGame(db);
    const skipped = await waiter(game, { phone: null });
    await freeSlot(db, game, 2);
    expect(await liveOffers(db, game.gameId)).toEqual([]);

    const offers = await inGame(db, game.gameId, async () => {
      await db.query("update public.people set phone = $2 where id = $1", [
        skipped.personId,
        randomPhone(),
      ]);
      await sweep(db);
      return liveOffers(db, game.gameId);
    });

    expect(offers).toEqual([{ personId: skipped.personId, slotNo: 2 }]);
  });

  it("breaks equal positions by who came first", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    await db.query(
      'update public.waitlist_entries set "position" = 5 where game_id = $1',
      [game.gameId],
    );

    await freeSlot(db, game, 2);

    expect(await queueOf(db, game.gameId)).toEqual([
      first.personId,
      second.personId,
    ]);
    expect((await onlyOffer(db, game.gameId)).person_id).toBe(first.personId);
  });
});

describe("an offered spot is held (AC-5)", () => {
  it("refuses another player who books it, moves onto it or takes any spot", async () => {
    const game = await fullGame(db);
    const playing = await newSignedInPerson(game.clubId);
    await freeSlot(db, game, 9);
    must(await bookSpot(playing.client, game.gameId, 9));
    await waiter(game);
    await freeSlot(db, game, 8);
    const outsider = await newSignedInPerson(game.clubId);

    expectRefused(
      await bookSpot(outsider.client, game.gameId, 8),
      "spot_offered",
    );
    expectRefused(await bookSpot(outsider.client, game.gameId), "game_full");
    expectRefused(
      await playing.client.schema("api").rpc("move_my_booking", {
        request_id: rid(),
        game_id: game.gameId,
        slot_no: 8,
      }),
      "spot_offered",
    );
  });
});

describe("how long an offer lasts (AC-6)", () => {
  // Quiet hours 22:00 to 08:00, 60 minutes, club time (UTC+8).
  it.each([
    ["in the day", "15:00", 60, "2031-01-11 16:00"],
    ["pauses at quiet hours", "21:40", 60, "2031-01-12 08:40"],
    ["made in quiet hours", "23:00", 60, "2031-01-12 09:00"],
    ["a longer offer over the night", "21:00", 180, "2031-01-12 10:00"],
  ])("%s", async (_, from, minutes, end) => {
    const club = await clubWithOwner();
    await db.query(
      "update public.clubs set quiet_start = '22:00', quiet_end = '08:00' where id = $1",
      [club.clubId],
    );

    const result = await db.query<{ ends: Date }>(
      "select app.offer_expiry($1, $2, $3, $4, $5) as ends",
      [
        club.clubId,
        `2031-01-11 ${from}+08`,
        minutes,
        "2031-01-14 15:00+08",
        "2031-01-14 21:00+08",
      ],
    );

    expect(result.rows[0]?.ends).toEqual(
      new Date(`${end.replace(" ", "T")}:00+08:00`),
    );
  });

  it("stops pausing once the rush window starts, and never runs past kickoff", async () => {
    const club = await clubWithOwner();
    await db.query(
      "update public.clubs set quiet_start = '22:00', quiet_end = '08:00' where id = $1",
      [club.clubId],
    );
    const ends = async (rush: string, starts: string) =>
      (
        await db.query<{ ends: Date }>(
          "select app.offer_expiry($1, '2031-01-11 21:40+08', 60, $2, $3) as ends",
          [club.clubId, rush, starts],
        )
      ).rows[0]?.ends;

    // 20 minutes are used by 22:00, and the clock runs again from 03:00.
    expect(await ends("2031-01-12 03:00+08", "2031-01-12 09:00+08")).toEqual(
      new Date("2031-01-12T03:40:00+08:00"),
    );
    expect(await ends("2031-01-11 21:45+08", "2031-01-11 22:10+08")).toEqual(
      new Date("2031-01-11T22:10:00+08:00"),
    );
  });

  it("gives an offer the club's minutes, and a new setting changes only new offers", async () => {
    const game = await fullGame(db);
    await setQuietNow(db, game.clubId, false);
    await waiter(game);
    await waiter(game);
    await freeSlot(db, game, 2);
    const old = await onlyOffer(db, game.gameId);

    must(
      await game.owner.client.schema("api").rpc("save_waitlist_settings", {
        request_id: rid(),
        offer_minutes: 15,
        rush_hours: 6,
      }),
    );
    await freeSlot(db, game, 3);

    const [before, after] = await offersOf(db, game.gameId, "live");
    const minutes = (offer: typeof before) =>
      ((offer?.expires_at.getTime() ?? 0) -
        (offer?.created_at.getTime() ?? 0)) /
      60_000;
    expect(before?.expires_at).toEqual(old.expires_at);
    expect([minutes(before), minutes(after)]).toEqual([60, 15]);
  });
});

describe("an offer that is not answered (AC-7)", () => {
  it("lapses, sends the person to the back and offers the spot to the next", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);

    const after = await inGame(db, game.gameId, async () => {
      await runOut(db, offer.id);
      await sweep(db);
      return {
        lapsed: (await offersOf(db, game.gameId, "lapsed")).map((o) => o.id),
        live: await liveOffers(db, game.gameId),
        queue: await queueOf(db, game.gameId),
      };
    });

    expect(after).toEqual({
      lapsed: [offer.id],
      live: [{ personId: second.personId, slotNo: 2 }],
      queue: [second.personId, first.personId],
    });
  });

  it("leaves the spot open to all when nobody is left, and asks nobody twice", async () => {
    const game = await fullGame(db);
    await waiter(game);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);

    const after = await inGame(db, game.gameId, async () => {
      await runOut(db, offer.id);
      await sweep(db);
      await sweep(db);
      return offersOf(db, game.gameId);
    });

    expect(after.map((row) => row.status)).toEqual(["lapsed"]);
  });

  it("asks a person again when the spot is freed again later", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);

    const live = await inGame(db, game.gameId, async () => {
      await runOut(db, offer.id);
      await sweep(db);
      await db.query(
        "update public.spots set freed_at = clock_timestamp() where game_id = $1 and slot_no = 2",
        [game.gameId],
      );
      await sweep(db);
      return liveOffers(db, game.gameId);
    });

    expect(live).toEqual([{ personId: first.personId, slotNo: 2 }]);
  });

  it("does not wait for a busy game: it does the others and leaves that one for later", async () => {
    const busy = await fullGame(db);
    const quiet = await fullGame(db);
    for (const game of [busy, quiet]) {
      await waiter(game);
      await freeSlot(db, game, 2);
    }
    const busyOffer = await onlyOffer(db, busy.gameId);
    const quietOffer = await onlyOffer(db, quiet.gameId);
    const lapsed = async (gameId: string) =>
      (await offersOf(db, gameId, "lapsed")).length;

    const result = await inGame(db, quiet.gameId, async () => {
      await runOut(db, busyOffer.id);
      await runOut(db, quietOffer.id);
      await other.query("begin");
      await other.query("select 1 from public.games where id = $1 for update", [
        busy.gameId,
      ]);
      await db.query("set local statement_timeout = '20s'");
      await sweep(db);
      const first = [await lapsed(busy.gameId), await lapsed(quiet.gameId)];
      await other.query("rollback");
      await sweep(db);
      return [first, [await lapsed(busy.gameId), await lapsed(quiet.gameId)]];
    }).finally(() => other.query("rollback"));

    expect(result).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });
});

describe("no thanks (AC-2, AC-8)", () => {
  it("ends the offer and the place as passed and offers the spot to the next at once", async () => {
    const game = await fullGame(db);
    const first = await signedInWaiter(game);
    const second = await waiter(game);
    await freeSlot(db, game, 2);

    must(await leaveQueue(first.client, game.gameId));

    expect(await entryStatus(db, first.entryId)).toBe("passed");
    const [passed] = await offersOf(db, game.gameId, "passed");
    expect(passed).toMatchObject({
      person_id: first.personId,
      answered_via: "app",
    });
    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: second.personId, slotNo: 2 },
    ]);
  });
});

describe("a message that did not arrive (AC-9)", () => {
  it.each(["failed", "no_recipient"])(
    "ends the offer as undelivered when its message is %s, keeps the place and passes the spot on",
    async (status) => {
      const game = await fullGame(db);
      const first = await waiter(game);
      const second = await waiter(game);
      await freeSlot(db, game, 2);
      const offer = await onlyOffer(db, game.gameId);

      const after = await inGame(db, game.gameId, async () => {
        await setOfferMessage(db, offer.id, status);
        await sweep(db);
        return {
          ended: (await offersOf(db, game.gameId, "undelivered")).map(
            (o) => o.id,
          ),
          live: await liveOffers(db, game.gameId),
          queue: await queueOf(db, game.gameId),
        };
      });

      expect(after).toEqual({
        ended: [offer.id],
        live: [{ personId: second.personId, slotNo: 2 }],
        queue: [first.personId, second.personId],
      });
    },
  );

  it("never counts as no answer when the message was still waiting at the end", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);

    const after = await inGame(db, game.gameId, async () => {
      await runOut(db, offer.id);
      await setOfferMessage(db, offer.id, "waiting");
      await sweep(db);
      return {
        statuses: (await offersOf(db, game.gameId)).map((o) => o.status),
        message: await offerMessage(db, offer.id),
        queue: await queueOf(db, game.gameId),
      };
    });

    expect(after.statuses.toSorted()).toEqual(["live", "undelivered"]);
    expect(after.message).toBe("not_needed");
    expect(after.queue).toEqual([first.personId, second.personId]);
  });
});

describe("an offer the person can no longer take (AC-29)", () => {
  it.each([
    [
      "their member row is not active",
      "update public.club_members set status = 'blocked' where id = $1",
      2,
    ],
    [
      "their position no longer opens a keeper spot",
      "update public.club_members set favourite_position = 'forward' where id = $1",
      1,
    ],
  ])(
    "takes it back when %s, and they keep their place",
    async (_, sql, slot) => {
      const game = await fullGame(db, { positionsMatter: true });
      const first = await waiter(game);
      await db.query(
        "update public.club_members set favourite_position = 'keeper' where id = $1",
        [first.memberId],
      );
      await freeSlot(db, game, slot);
      const offer = await onlyOffer(db, game.gameId);

      const after = await inGame(db, game.gameId, async () => {
        await setOfferMessage(db, offer.id, "sent");
        await db.query(sql, [first.memberId]);
        await sweep(db);
        return {
          offers: (await offersOf(db, game.gameId)).map((o) => o.status),
          queue: await queueOf(db, game.gameId),
          told: await toldOf(db, game.clubId, "waitlist_withdrawn"),
        };
      });

      expect(after).toEqual({
        offers: ["withdrawn"],
        queue: [first.personId],
        told: [first.personId],
      });
    },
  );

  it("takes it back when they became blocked for unpaid money", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);
    await oweOldGame(db, game, first.personId);

    const status = await inGame(db, game.gameId, async () => {
      await sweep(db);
      return (await offersOf(db, game.gameId)).find((o) => o.id === offer.id)
        ?.status;
    });

    expect(status).toBe("withdrawn");
    expect(await entryStatus(db, first.entryId)).toBe("waiting");
  });

  it("keeps it when they only lose their phone, since they can answer in the app", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);

    const live = await inGame(db, game.gameId, async () => {
      await setOfferMessage(db, offer.id, "sent");
      await db.query("update public.people set phone = null where id = $1", [
        first.personId,
      ]);
      await sweep(db);
      return (await offersOf(db, game.gameId, "live")).map((o) => o.id);
    });

    expect(live).toEqual([offer.id]);
  });
});

describe("the rush window (AC-10, AC-11)", () => {
  it("makes no offer and tells everyone who may take the spot, at once and once", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    await waiter(game, { phone: null });
    await startRush(db, game.gameId);

    await freeSlot(db, game, 2);
    await freeSlot(db, game, 3);

    expect(await offersOf(db, game.gameId)).toEqual([]);
    const rush = await noticesOf(db, game.clubId, "waitlist_rush");
    // The club is in quiet hours, and it does not matter.
    expect(rush.every((notice) => notice.urgent)).toBe(true);
    expect(rush.map((notice) => notice.person_id).toSorted()).toEqual(
      [first.personId, second.personId].toSorted(),
    );
  });

  it("starts earlier when quiet hours would hold an offer's message into it", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    // Quiet for 2 more hours, and the window itself starts in 1 hour.
    await moveKickoff(db, game.gameId, new Date(Date.now() + hours(7)));

    await freeSlot(db, game, 2);

    expect(await offersOf(db, game.gameId)).toEqual([]);
    expect(await toldOf(db, game.clubId, "waitlist_rush")).toEqual([
      first.personId,
    ]);
  });

  it("follows the club's own rush hours", async () => {
    const game = await fullGame(db);
    await setQuietNow(db, game.clubId, false);
    await waiter(game);
    await db.query("update public.clubs set rush_hours = 2 where id = $1", [
      game.clubId,
    ]);
    await startRush(db, game.gameId);

    await freeSlot(db, game, 2);

    expect(await liveOffers(db, game.gameId)).toHaveLength(1);
  });

  it("lets offers that are already out run their promised time", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    await freeSlot(db, game, 2);

    const live = await inGame(db, game.gameId, async () => {
      await db.query(
        "update public.games set starts_at = now() + interval '3 hours' where id = $1",
        [game.gameId],
      );
      await db.query(
        "update public.waitlist_offers set expires_at = now() + interval '30 minutes' where game_id = $1",
        [game.gameId],
      );
      await sweep(db);
      return liveOffers(db, game.gameId);
    });

    expect(live).toEqual([{ personId: first.personId, slotNo: 2 }]);
  });

  it("tells them again only after every spot was taken and one opens", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    await startRush(db, game.gameId);
    const quick = await newSignedInPerson(game.clubId);
    await freeSlot(db, game, 2);
    must(await bookSpot(quick.client, game.gameId, 2));

    await freeSlot(db, game, 3);

    expect(await toldOf(db, game.clubId, "waitlist_rush")).toEqual([
      first.personId,
      first.personId,
    ]);
  });

  it("never tells a person about the spot whose offer they let lapse", async () => {
    const game = await fullGame(db);
    const asked = await waiter(game);
    const other = await waiter(game);
    await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);

    const told = await inGame(db, game.gameId, async () => {
      await db.query(
        "update public.games set starts_at = now() + interval '3 hours' where id = $1",
        [game.gameId],
      );
      await runOut(db, offer.id);
      await sweep(db);
      return toldOf(db, game.clubId, "waitlist_rush");
    });

    expect(told).toEqual([other.personId]);
    expect(told).not.toContain(asked.personId);
  });
});

describe("booking from the waitlist (AC-16)", () => {
  it("books the offered spot with a normal charge and ends the place as booked", async () => {
    const game = await fullGame(db);
    const first = await signedInWaiter(game);
    await freeSlot(db, game, 6);

    const booked = must(await bookSpot(first.client, game.gameId)) as {
      booking_id: string;
      slot_no: number;
      activity_id: string;
    };

    expect(booked.slot_no).toBe(6);
    const entry = await db.query(
      "select status, booking_id from public.waitlist_entries where id = $1",
      [first.entryId],
    );
    expect(entry.rows).toEqual([
      { status: "booked", booking_id: booked.booking_id },
    ]);
    const [offer] = await offersOf(db, game.gameId);
    expect(offer).toMatchObject({ status: "accepted", answered_via: "app" });
    const record = await db.query(
      "select after from public.activity where id = $1",
      [booked.activity_id],
    );
    expect(record.rows[0].after).toMatchObject({
      from_waitlist: true,
      amount_sen: 1500,
    });
  });

  it("starts the normal hold on a pay first game", async () => {
    const game = await fullGame(db);
    await db.query(
      "update public.games set payment_timing = 'first', hold_minutes = 30 where id = $1",
      [game.gameId],
    );
    const first = await signedInWaiter(game);
    await freeSlot(db, game, 6);

    const booked = must(await bookSpot(first.client, game.gameId, 6)) as {
      booking_id: string;
    };

    const hold = await db.query<{ minutes: number }>(
      `select round(extract(epoch from hold_until - created_at) / 60)::int as minutes
         from public.bookings where id = $1`,
      [booked.booking_id],
    );
    expect(hold.rows[0]?.minutes).toBe(30);
  });

  it("ends the place as booked for a rush booking and for an admin's", async () => {
    const game = await fullGame(db);
    const byThemselves = await signedInWaiter(game);
    const byAdmin = await waiter(game);
    await startRush(db, game.gameId);
    await freeSlot(db, game, 2);
    await freeSlot(db, game, 3);

    must(await bookSpot(byThemselves.client, game.gameId, 2));
    must(await adminBook(game.owner.client, game.gameId, 3, byAdmin.personId));

    expect(await entryStatus(db, byThemselves.entryId)).toBe("booked");
    expect(await entryStatus(db, byAdmin.entryId)).toBe("booked");
  });

  it("frees the offered spot for the next person when they are booked on another", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    await freeSlot(db, game, 2);
    await freeSlot(db, game, 3);
    const offers = await offersOf(db, game.gameId, "live");
    const seconds = offers.find((o) => o.person_id === second.personId);
    const third = await waiter(game);

    // First had slot 2. The owner puts them on second's slot 3 instead.
    must(
      await adminBook(
        game.owner.client,
        game.gameId,
        3,
        first.personId,
        seconds?.id,
      ),
    );

    // Second's offer moves to slot 2, silently, and third still waits.
    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: second.personId, slotNo: 2 },
    ]);
    expect(await toldOf(db, game.clubId, "waitlist_withdrawn")).toEqual([]);
    expect(await queueOf(db, game.gameId)).toEqual([
      second.personId,
      third.personId,
    ]);
  });
});

describe("news for people who wait (AC-22)", () => {
  it("tells them a game is cancelled and closes the queue", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    await freeSlot(db, game, 2);

    must(
      await game.owner.client.schema("api").rpc("cancel_game", {
        request_id: rid(),
        game_id: game.gameId,
        stop_series: false,
      }),
    );

    const told = await toldOf(db, game.clubId, "game_cancelled");
    expect(told).toEqual(
      expect.arrayContaining([first.personId, second.personId]),
    );
    expect(await entryStatus(db, first.entryId)).toBe("closed");
    expect(await entryStatus(db, second.entryId)).toBe("closed");
    expect((await offersOf(db, game.gameId)).map((o) => o.status)).toEqual([
      "withdrawn",
    ]);
  });

  it("tells them when the price changes, and a held offer message says the new price", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const second = await waiter(game);
    await freeSlot(db, game, 2);

    await editGame(db, game.owner.client, game.gameId, { priceSen: 2000 });

    expect(await toldOf(db, game.clubId, "game_changed")).toEqual(
      expect.arrayContaining([first.personId, second.personId]),
    );
    const [message] = await noticesOf(db, game.clubId, "waitlist_offer");
    expect(message?.values.price_sen).toBe(2000);
  });

  it("tells whoever still waits at kickoff that no spot opened, once", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const kickoff = await startOf(game.gameId);

    const after = await inGame(db, game.gameId, async () => {
      const at = new Date(kickoff.getTime() + 1000);
      await sweep(db, at);
      await sweep(db, at);
      return {
        told: await toldOf(db, game.clubId, "waitlist_not_filled"),
        status: await entryStatus(db, first.entryId),
      };
    });

    expect(after).toEqual({ told: [first.personId], status: "closed" });
  });
});

describe("an undo that needs an offered spot (AC-23)", () => {
  it("wins, takes the offer back and sends neither message when none went out", async () => {
    const game = await fullGame(db);
    const first = await waiter(game);
    const removal = await freeSlot(db, game, 2);
    const offer = await onlyOffer(db, game.gameId);

    must(await undo(game.owner.client, removal));

    expect(await bookingOn(db, game.gameId, 2)).not.toBe("");
    expect((await offersOf(db, game.gameId)).map((o) => o.status)).toEqual([
      "withdrawn",
    ]);
    expect(await offerMessage(db, offer.id)).toBe("not_needed");
    expect(await toldOf(db, game.clubId, "waitlist_withdrawn")).toEqual([]);
    expect(await entryStatus(db, first.entryId)).toBe("waiting");
  });

  it("is refused with spot_taken once the offer was accepted", async () => {
    const game = await fullGame(db);
    const first = await signedInWaiter(game);
    const removal = await freeSlot(db, game, 2);
    must(await bookSpot(first.client, game.gameId, 2));

    expectRefused(await undo(game.owner.client, removal), "spot_taken");
  });
});
