import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPerson, newSignedInPerson, type Client } from "./accounts";
import { book, clubWithGame, databaseClient } from "./activity";
import { systemClient } from "./clients";
import { must, rid } from "./fixtures";

// Spec 0011, AC-27: merging two people ends a waiting hand over offer that
// would then be to oneself or to someone already booked in the game, keeps
// every offer row on the kept person, and undoing the merge points the rows
// back. The people check on spot_handovers only forbids a waiting offer to
// oneself, so an ended offer between the two merged people can be kept.

const db = databaseClient();
const system = systemClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

type Offer = {
  readonly status: string;
  readonly from_person_id: string;
  readonly to_person_id: string;
};

async function offerRow(handoverId: string): Promise<Offer> {
  const result = await db.query<Offer>(
    "select status, from_person_id, to_person_id from public.spot_handovers where id = $1",
    [handoverId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error("offer missing");
  return row;
}

/** A game in a club that allows hand overs, with a player booked on slot 1. */
async function handOverGame() {
  const game = await clubWithGame();
  must(
    await system
      .from("clubs")
      .update({ hand_over_on: true })
      .eq("id", game.clubId),
  );
  const player = await newSignedInPerson(game.clubId);
  const booked = await book(player.client, game.gameId, 1);
  return { ...game, player, bookingId: booked.bookingId };
}

async function offerSpot(
  client: Client,
  gameId: string,
  toPersonId: string,
): Promise<string> {
  const offered = must(
    await client.schema("api").rpc("offer_spot", {
      request_id: rid(),
      game_id: gameId,
      to_person_id: toPersonId,
    }),
  ) as { handover_id: string };
  return offered.handover_id;
}

/** A player booked in a hand over club, who offered the spot to a walk up. */
async function offerToWalkUp() {
  const game = await handOverGame();
  const friend = await newPerson(game.clubId, {
    kind: "walk_up",
    phone: null,
  });
  const handoverId = await offerSpot(
    game.player.client,
    game.gameId,
    friend.personId,
  );
  return { ...game, friend, handoverId };
}

async function declineOffer(handoverId: string): Promise<void> {
  await db.query(
    "update public.spot_handovers set status = 'declined', ended_at = now() where id = $1",
    [handoverId],
  );
}

async function merge(owner: Client, keep: string, lose: string) {
  const merged = must(
    await owner.schema("api").rpc("merge_people", {
      request_id: rid(),
      keep_person_id: keep,
      merge_person_id: lose,
    }),
  ) as { merge_id: string };
  return merged.merge_id;
}

async function undoMerge(owner: Client, mergeId: string): Promise<void> {
  must(
    await owner
      .schema("api")
      .rpc("undo_merge", { request_id: rid(), merge_id: mergeId }),
  );
}

/** Inserts an offer row straight into the table; gives the error, if any. */
async function insertOffer(
  game: Awaited<ReturnType<typeof handOverGame>>,
  status: "waiting" | "declined",
): Promise<string | undefined> {
  try {
    await db.query(
      `insert into public.spot_handovers
         (club_id, game_id, booking_id, from_person_id, to_person_id, status, ended_at)
       values ($1, $2, $3, $4, $4, $5, case when $5 = 'waiting' then null else now() end)`,
      [game.clubId, game.gameId, game.bookingId, game.player.personId, status],
    );
    return undefined;
  } catch (error) {
    return (error as { constraint?: string }).constraint ?? String(error);
  }
}

describe("the people check on hand over offers", () => {
  it("refuses a waiting offer to oneself", async () => {
    const game = await handOverGame();
    expect(await insertOffer(game, "waiting")).toBe(
      "spot_handovers_people_check",
    );
  });

  it("allows an ended offer whose two people are now one", async () => {
    const game = await handOverGame();
    expect(await insertOffer(game, "declined")).toBeUndefined();
  });
});

describe("merging people with a hand over between them (AC-27)", () => {
  for (const state of ["waiting", "declined"] as const) {
    for (const direction of ["keep the giver", "keep the friend"] as const) {
      it(`merges a ${state} offer when you ${direction}, and undo points it back`, async () => {
        const game = await offerToWalkUp();
        if (state === "declined") await declineOffer(game.handoverId);
        const before = await offerRow(game.handoverId);

        const keep =
          direction === "keep the giver"
            ? game.player.personId
            : game.friend.personId;
        const lose =
          direction === "keep the giver"
            ? game.friend.personId
            : game.player.personId;

        const mergeId = await merge(game.owner.client, keep, lose);

        const after = await offerRow(game.handoverId);
        expect(after.status).not.toBe("waiting");
        expect(after.from_person_id).toBe(keep);
        expect(after.to_person_id).toBe(keep);

        await undoMerge(game.owner.client, mergeId);
        const undone = await offerRow(game.handoverId);
        expect(undone.from_person_id).toBe(before.from_person_id);
        expect(undone.to_person_id).toBe(before.to_person_id);
      });
    }
  }

  it("merges an accepted offer between the two people, and undo points it back", async () => {
    const game = await handOverGame();
    const friend = await newSignedInPerson(game.clubId);
    const handoverId = await offerSpot(
      game.player.client,
      game.gameId,
      friend.personId,
    );
    must(
      await friend.client.schema("api").rpc("answer_handover", {
        request_id: rid(),
        handover_id: handoverId,
        accept: true,
      }),
    );

    // Two people who both sign in can't be merged, so the friend's record
    // loses its sign in first, like a second record made by mistake.
    await db.query(
      "update public.people set auth_user_id = null where id = $1",
      [friend.personId],
    );

    const mergeId = await merge(
      game.owner.client,
      game.player.personId,
      friend.personId,
    );
    expect(await offerRow(handoverId)).toEqual({
      status: "accepted",
      from_person_id: game.player.personId,
      to_person_id: game.player.personId,
    });

    await undoMerge(game.owner.client, mergeId);
    expect(await offerRow(handoverId)).toEqual({
      status: "accepted",
      from_person_id: game.player.personId,
      to_person_id: friend.personId,
    });
  });

  it("ends a waiting offer whose friend is merged into someone booked in the game", async () => {
    const game = await offerToWalkUp();
    const other = await newSignedInPerson(game.clubId);
    await book(other.client, game.gameId, 2);

    const mergeId = await merge(
      game.owner.client,
      other.personId,
      game.friend.personId,
    );
    const after = await offerRow(game.handoverId);
    expect(after.status).not.toBe("waiting");
    expect(after.to_person_id).toBe(other.personId);

    await undoMerge(game.owner.client, mergeId);
    expect((await offerRow(game.handoverId)).to_person_id).toBe(
      game.friend.personId,
    );
  });

  it("keeps a waiting offer waiting when the friend is merged into someone free", async () => {
    const game = await offerToWalkUp();
    const kept = await newPerson(game.clubId, { signedIn: false });

    const mergeId = await merge(
      game.owner.client,
      kept.personId,
      game.friend.personId,
    );
    expect(await offerRow(game.handoverId)).toEqual({
      status: "waiting",
      from_person_id: game.player.personId,
      to_person_id: kept.personId,
    });

    await undoMerge(game.owner.client, mergeId);
    expect(await offerRow(game.handoverId)).toEqual({
      status: "waiting",
      from_person_id: game.player.personId,
      to_person_id: game.friend.personId,
    });
  });
});
