import twilio from "twilio";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newPerson } from "./accounts";
import { databaseClient } from "./activity";
import { visitorClient } from "./clients";
import { must, randomPhone, rid } from "./fixtures";
import { moveKickoff, onlyNotice } from "./notices";
import {
  addWaiting,
  adminBook,
  entryStatus,
  freeSlot,
  fullGame,
  liveOffers,
  offersOf,
  oweOldGame,
  startRush,
  waiter,
  type FullGame,
} from "./waitlist";

// Spec 0010, answering in WhatsApp (AC-12 to AC-15): taps on the two buttons
// through the real inbound route, with real signatures, into the real
// database.

const TOKEN = "test-auth-token-0010";
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "";
const PATH = "/api/twilio/inbound";

vi.mock("server-only", () => ({}));
vi.stubEnv("TWILIO_AUTH_TOKEN", TOKEN);
vi.stubEnv("NOTIFY_MODE", "log");

const { POST } = await import("@/app/api/twilio/inbound/route");

const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await db.end();
});

type Tap = {
  readonly phone: string | undefined;
  readonly payload?: string;
  readonly sid?: string;
  readonly signature?: string;
};

/** One incoming WhatsApp message; gives the status and the reply. */
async function send({ phone, payload, sid, signature }: Tap) {
  const params: Record<string, string> = {
    From: `whatsapp:${phone}`,
    Body: "Yes, book me",
    MessageSid: sid ?? `SM${rid()}`,
    ...(payload === undefined ? {} : { ButtonPayload: payload }),
  };
  const response = await POST(
    new Request(`http://localhost${PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature":
          signature ??
          twilio.getExpectedTwilioSignature(TOKEN, `${SITE}${PATH}`, params),
      },
      body: new URLSearchParams(params).toString(),
    }),
  );
  return { status: response.status, text: await response.text() };
}

const yes = (entryId: string) => `waitlist:yes:${entryId}`;
const no = (entryId: string) => `waitlist:no:${entryId}`;

/** The slots a person holds in the game now. */
async function slotsOf(gameId: string, personId: string) {
  const result = await db.query<{ slot_no: number }>(
    `select s.slot_no from public.bookings b join public.spots s on s.id = b.spot_id
      where b.game_id = $1 and b.person_id = $2 and b.status = 'active'`,
    [gameId, personId],
  );
  return result.rows.map((row) => row.slot_no);
}

/** How many answers about this game were stored, by result. */
async function storedAnswers(gameId: string) {
  const result = await db.query<{ result: string }>(
    `select result ->> 'result' as result from public.request_log
      where action = 'answer_waitlist' and result ->> 'game_id' = $1`,
    [gameId],
  );
  return result.rows.map((row) => row.result);
}

async function offered() {
  const game = await fullGame(db);
  const person = await waiter(game);
  await freeSlot(db, game, 2);
  return { game, person };
}

describe("yes to an offer (AC-13, AC-14)", () => {
  it("books the offered spot and answers with the spot, price and pay link", async () => {
    const { game, person } = await offered();

    const reply = await send({
      phone: person.phone,
      payload: yes(person.entryId),
    });

    expect(await slotsOf(game.gameId, person.personId)).toEqual([2]);
    expect(await entryStatus(db, person.entryId)).toBe("booked");
    const [offer] = await offersOf(db, game.gameId);
    expect(offer).toMatchObject({
      status: "accepted",
      answered_via: "whatsapp",
    });
    expect(reply.status).toBe(200);
    expect(reply.text).toContain("in! ");
    expect(reply.text).toContain("spot 2");
    expect(reply.text).toContain("15.00");
    expect(reply.text).toContain("/pay?booking=");
  });

  it("sends no second WhatsApp message for that booking", async () => {
    const { game, person } = await offered();

    await send({ phone: person.phone, payload: yes(person.entryId) });

    const notice = await onlyNotice(db, game.clubId, "booking_received");
    expect(notice.person_id).toBe(person.personId);
    expect(["waiting", "sending"]).not.toContain(notice.whatsapp_status);
    const jobs = await db.query(
      "select 1 from public.jobs where kind = 'send_notice' and record_id = $1 and status = 'due'",
      [notice.id],
    );
    expect(jobs.rowCount).toBe(0);
  });

  it("books once and says the same when Twilio delivers the tap twice", async () => {
    const { game, person } = await offered();
    const tap = {
      phone: person.phone,
      payload: yes(person.entryId),
      sid: `SM${rid()}`,
    };

    const first = await send(tap);
    const again = await send(tap);

    expect(again).toEqual(first);
    expect(await storedAnswers(game.gameId)).toEqual(["booked"]);
    expect(await slotsOf(game.gameId, person.personId)).toEqual([2]);
  });
});

describe("who may answer (AC-12)", () => {
  it("refuses a tap that Twilio did not sign", async () => {
    const { game, person } = await offered();

    const reply = await send({
      phone: person.phone,
      payload: yes(person.entryId),
      signature: "forged",
    });

    expect(reply.status).toBe(403);
    expect(await slotsOf(game.gameId, person.personId)).toEqual([]);
  });

  it("does nothing for another person's number, member or stranger", async () => {
    const { game, person } = await offered();
    const member = await newPerson(game.clubId, { signedIn: false });

    for (const phone of [member.phone, randomPhone()]) {
      const reply = await send({ phone, payload: no(person.entryId) });
      expect(reply.text).toContain("Not on the waitlist");
      expect(reply.text).not.toContain(game.gameId);
    }
    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: person.personId, slotNo: 2 },
    ]);
  });

  it("lets a parent answer for a child only while the child has no phone", async () => {
    const game = await fullGame(db);
    const parent = await newPerson(game.clubId, { signedIn: false });
    const responsible = { responsiblePersonId: parent.personId } as const;
    const child = await waiter(game, {
      ...responsible,
      kind: "managed",
      phone: null,
    });
    const grown = await waiter(game, responsible);
    await freeSlot(db, game, 2);
    await freeSlot(db, game, 3);

    await send({ phone: parent.phone, payload: yes(child.entryId) });
    await send({ phone: parent.phone, payload: yes(grown.entryId) });

    expect(await slotsOf(game.gameId, child.personId)).toEqual([2]);
    expect(await slotsOf(game.gameId, grown.personId)).toEqual([]);
  });

  it("is closed to a visitor calling the wrapper directly", async () => {
    const { game, person } = await offered();

    const result = await visitorClient()
      .schema("api")
      .rpc("system_answer_waitlist", {
        request_id: rid(),
        phone: person.phone ?? "",
        answer: "yes",
        entry_id: person.entryId,
      });

    expect(result.error).not.toBeNull();
    expect(await slotsOf(game.gameId, person.personId)).toEqual([]);
  });
});

describe("yes with no live offer (AC-13)", () => {
  it("books any spot they can take in the rush window, first tap first", async () => {
    const game = await fullGame(db);
    const quick = await waiter(game);
    const slow = await waiter(game);
    await startRush(db, game.gameId);
    await freeSlot(db, game, 4);

    const first = await send({
      phone: quick.phone,
      payload: yes(quick.entryId),
    });
    const second = await send({
      phone: slow.phone,
      payload: yes(slow.entryId),
    });

    expect(first.text).toContain("in! ");
    expect(second.text).toContain("That spot just went");
    expect(await slotsOf(game.gameId, quick.personId)).toEqual([4]);
    expect(await entryStatus(db, slow.entryId)).toBe("waiting");
  });
});

describe("no (AC-8, AC-13)", () => {
  it("passes the spot on, and a late yes after it changes nothing", async () => {
    const { game, person } = await offered();
    const next = must(
      await addWaiting(game.owner.client, game.gameId, {
        person_id: (await newPerson(game.clubId, { signedIn: false })).personId,
      }),
    ) as { person_id: string };

    const reply = await send({
      phone: person.phone,
      payload: no(person.entryId),
    });
    const late = await send({
      phone: person.phone,
      payload: yes(person.entryId),
    });

    expect(reply.text).toContain("off the waitlist");
    expect(late.text).toContain("Not on the waitlist");
    expect(await entryStatus(db, person.entryId)).toBe("passed");
    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: next.person_id, slotNo: 2 },
    ]);
  });
});

describe("every other answer, stored too (AC-14)", () => {
  type Change = (
    game: FullGame,
    person: Awaited<ReturnType<typeof waiter>>,
  ) => Promise<unknown>;
  const cases: readonly (readonly [string, string, Change])[] = [
    [
      "payment_overdue",
      "/me/money",
      (game, person) => oweOldGame(db, game, person.personId),
    ],
    [
      "cannot_book",
      "ask the club",
      (_, person) =>
        db.query(
          "update public.club_members set status = 'blocked' where id = $1",
          [person.memberId],
        ),
    ],
    [
      "already_booked",
      "Already booked",
      async (game, person) =>
        must(
          await adminBook(game.owner.client, game.gameId, 2, person.personId),
        ),
    ],
    [
      "game_cancelled",
      "was cancelled",
      async (game) =>
        must(
          await game.owner.client.schema("api").rpc("cancel_game", {
            request_id: rid(),
            game_id: game.gameId,
            stop_series: false,
          }),
        ),
    ],
    [
      "game_started",
      "already started",
      (game) => moveKickoff(db, game.gameId, new Date(Date.now() - 60_000)),
    ],
  ];

  it.each(cases)("answers %s", async (result, words, change) => {
    const { game, person } = await offered();
    await change(game, person);

    const reply = await send({
      phone: person.phone,
      payload: yes(person.entryId),
    });

    expect(reply.text).toContain(words);
    expect(await storedAnswers(game.gameId)).toEqual([result]);
  });
});

describe("anything that is not a known button (AC-15)", () => {
  it("gets the usual reply once a day, while taps are always answered", async () => {
    const { person } = await offered();
    const { phone } = person;

    const plain = await send({ phone });
    const unknown = await send({ phone, payload: "waitlist:maybe:1" });
    const tap = await send({ phone, payload: yes(person.entryId) });
    const again = await send({ phone, payload: yes(person.entryId) });

    expect(plain.text).toContain("only sends updates");
    expect(unknown.text).toContain("<Response/>");
    expect(tap.text).toContain("in! ");
    expect(again.text).toContain("Already booked");
  });
});
