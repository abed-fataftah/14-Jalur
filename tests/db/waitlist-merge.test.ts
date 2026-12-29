import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseClient } from "./activity";
import { newPerson } from "./accounts";
import { must, rid } from "./fixtures";
import {
  adminBook,
  entryStatus,
  freeSlot,
  fullGame,
  liveOffers,
  queueOf,
  waiter,
  type FullGame,
} from "./waitlist";

// Spec 0010, AC-26: merging two records of one person moves the waiting
// places, and undoing the merge moves back exactly those.

const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

async function merge(game: FullGame, keep: string, lose: string) {
  const merged = must(
    await game.owner.client.schema("api").rpc("merge_people", {
      request_id: rid(),
      keep_person_id: keep,
      merge_person_id: lose,
    }),
  ) as { merge_id: string };
  return merged.merge_id;
}

async function undoMerge(game: FullGame, mergeId: string): Promise<void> {
  must(
    await game.owner.client
      .schema("api")
      .rpc("undo_merge", { request_id: rid(), merge_id: mergeId }),
  );
}

describe("merging people who wait (AC-26)", () => {
  it("moves the place to the kept person, with its offer, and back on undo", async () => {
    const game = await fullGame(db);
    const kept = await newPerson(game.clubId, { signedIn: false });
    const loser = await waiter(game, { kind: "walk_up", phone: null });
    const other = await waiter(game);

    const mergeId = await merge(game, kept.personId, loser.personId);
    expect(await queueOf(db, game.gameId)).toEqual([
      kept.personId,
      other.personId,
    ]);
    // The kept person can be reached, so they are the one asked now.
    await freeSlot(db, game, 2);
    expect(await liveOffers(db, game.gameId)).toEqual([
      { personId: kept.personId, slotNo: 2 },
    ]);

    await undoMerge(game, mergeId);
    expect(await queueOf(db, game.gameId)).toEqual([
      loser.personId,
      other.personId,
    ]);
  });

  it("keeps the better place when both wait, and the undo leaves the other closed", async () => {
    const game = await fullGame(db);
    const loser = await waiter(game, { kind: "walk_up", phone: null });
    const between = await waiter(game);
    const kept = await waiter(game);

    const mergeId = await merge(game, kept.personId, loser.personId);
    expect(await queueOf(db, game.gameId)).toEqual([
      kept.personId,
      between.personId,
    ]);
    expect(await entryStatus(db, kept.entryId)).toBe("closed");

    await undoMerge(game, mergeId);
    expect(await queueOf(db, game.gameId)).toEqual([
      loser.personId,
      between.personId,
    ]);
    expect(await entryStatus(db, kept.entryId)).toBe("closed");
  });

  it("closes the place for good when the kept person plays in that game", async () => {
    const game = await fullGame(db);
    const kept = await newPerson(game.clubId, { signedIn: false });
    await freeSlot(db, game, 2);
    must(await adminBook(game.owner.client, game.gameId, 2, kept.personId));
    const loser = await waiter(game, { kind: "walk_up", phone: null });

    const mergeId = await merge(game, kept.personId, loser.personId);
    expect(await entryStatus(db, loser.entryId)).toBe("closed");

    await undoMerge(game, mergeId);
    expect(await entryStatus(db, loser.entryId)).toBe("closed");
  });
});
