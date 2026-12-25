import { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, localParts } from "@/lib/game-time";
import { spotRoles } from "@/lib/pitch/roles";
import { newSignedInPerson, type Client } from "./accounts";
import { systemClient, visitorClient } from "./clients";
import { expectRefused, must, newClub, newMember, rid } from "./fixtures";

// Spec 0005: game creation and weekly games, through the api wrappers as a
// signed in owner, helper or player. Each test makes its own club, so no
// test sees another's games. The tick has no grant, so the series tests run
// app.open_series_games over a direct Postgres connection.

const KL = "Asia/Kuala_Lumpur";
const DB_URL =
  process.env.SUPABASE_DB_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

const system = systemClient();
const db = new PgClient({ connectionString: DB_URL });

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

/** A club date some days from today, in club time. */
function clubDate(daysAhead: number): string {
  return addDays(localParts(new Date(), KL).date, daysAhead);
}

/** The first club date at least `minDays` ahead that falls on `isoWeekday`. */
function nextWeekday(isoWeekday: number, minDays = 3): string {
  const start = clubDate(minDays);
  const weekday = localParts(`${start}T04:00:00Z`, KL).isoWeekday;
  return addDays(start, (isoWeekday - weekday + 7) % 7);
}

type GameArgs = {
  request_id: string;
  field_id: string;
  local_date: string;
  local_start: string;
  duration_minutes: number;
  players_per_side: number;
  formation: string;
  player_limit: number;
  price_sen: number;
  positions_matter: boolean;
  repeat_weekly: boolean;
  keepers_open_hours: number;
  field_cost_sen?: number;
  name?: string;
};

function gameArgs(fieldId: string, changes: Partial<GameArgs> = {}): GameArgs {
  return {
    request_id: rid(),
    field_id: fieldId,
    local_date: clubDate(3),
    local_start: "21:00",
    duration_minutes: 90,
    players_per_side: 7,
    formation: "2-3-1",
    player_limit: 14,
    price_sen: 1500,
    positions_matter: true,
    repeat_weekly: false,
    keepers_open_hours: 24,
    ...changes,
  };
}

function createGame(client: Client, args: GameArgs) {
  return client.schema("api").rpc("create_game", args);
}

/** A club with a signed in owner and one field the owner added. */
async function clubWithOwner() {
  const clubId = await newClub();
  const owner = await newSignedInPerson(clubId, { role: "owner" });
  const field = must(
    await owner.client.schema("api").rpc("add_field", {
      request_id: rid(),
      name: `Field ${rid().slice(0, 8)}`,
    }),
  ) as { field_id: string; name: string };
  return { clubId, owner, fieldId: field.field_id, fieldName: field.name };
}

/** Makes a game as the owner and gives its id. */
async function ownerGame(
  owner: { readonly client: Client },
  fieldId: string,
  changes: Partial<GameArgs> = {},
): Promise<string> {
  const data = must(
    await createGame(owner.client, gameArgs(fieldId, changes)),
  ) as { game_id: string };
  return data.game_id;
}

async function readGame(gameId: string) {
  return must(
    await system
      .from("games")
      .select(
        "id, club_id, name, starts_at, status, version, price_sen, field_cost_sen, player_limit, players_per_side, formation, series_id",
      )
      .eq("id", gameId)
      .single(),
  );
}

async function readSpots(gameId: string) {
  return must(
    await system
      .from("spots")
      .select("id, slot_no, role, status")
      .eq("game_id", gameId)
      .order("slot_no"),
  );
}

async function readSeries(seriesId: string) {
  return must(
    await system
      .from("game_series")
      .select("id, weekday, start_time, price_sen, stopped_at")
      .eq("id", seriesId)
      .single(),
  );
}

/** Books members onto the given slots, oldest first, as a booking would. */
async function book(
  clubId: string,
  gameId: string,
  slots: readonly number[],
): Promise<void> {
  const spots = await readSpots(gameId);
  for (const slot of slots) {
    const spot = spots.find((row) => row.slot_no === slot);
    const personId = await newMember(clubId);
    must(
      await system.from("bookings").insert({
        club_id: clubId,
        game_id: gameId,
        spot_id: spot?.id ?? "",
        person_id: personId,
      }),
    );
  }
}

/** Active bookings with the slot each one holds. */
async function activeBookings(gameId: string) {
  const rows = must(
    await system
      .from("bookings")
      .select("id, person_id, spots (slot_no, status)")
      .eq("game_id", gameId)
      .eq("status", "active"),
  );
  return rows.map((row) => ({
    id: row.id,
    personId: row.person_id,
    slotNo: row.spots.slot_no,
    spotStatus: row.spots.status,
  }));
}

/** The update wrapper's arguments for a game as it was created. */
function updateArgs(
  gameId: string,
  version: number,
  created: GameArgs,
  changes: Record<string, unknown> = {},
) {
  return {
    request_id: rid(),
    game_id: gameId,
    expected_version: version,
    field_id: created.field_id,
    local_date: created.local_date,
    local_start: created.local_start,
    duration_minutes: created.duration_minutes,
    players_per_side: created.players_per_side,
    formation: created.formation,
    player_limit: created.player_limit,
    price_sen: created.price_sen,
    positions_matter: created.positions_matter,
    apply_to: "this",
    repeat_weekly: created.repeat_weekly,
    keepers_open_hours: created.keepers_open_hours,
    ...changes,
  };
}

async function moveStartToPast(gameId: string, daysAgo: number): Promise<void> {
  must(
    await system
      .from("games")
      .update({
        starts_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
      })
      .eq("id", gameId),
  );
}

describe("api.add_field (AC-5)", () => {
  it("adds a field and keeps a repeated request to one field", async () => {
    const clubId = await newClub();
    const owner = await newSignedInPerson(clubId, { role: "owner" });
    const requestId = rid();
    const args = {
      request_id: requestId,
      name: "Futsal Arena",
      map_url: "https://maps.example.com/arena",
    };

    const first = must(await owner.client.schema("api").rpc("add_field", args));
    const second = must(
      await owner.client.schema("api").rpc("add_field", args),
    );

    expect(second).toEqual(first);
    const fields = must(
      await system.from("fields").select("id, map_url").eq("club_id", clubId),
    );
    expect(fields).toEqual([
      { id: (first as { field_id: string }).field_id, map_url: args.map_url },
    ]);
  });

  it("refuses a name the club already has, in any case", async () => {
    const { owner, fieldName } = await clubWithOwner();

    const result = await owner.client.schema("api").rpc("add_field", {
      request_id: rid(),
      name: fieldName.toUpperCase(),
    });

    expectRefused(result, "field_name_taken");
  });

  it("refuses a map link that is not https", async () => {
    const clubId = await newClub();
    const owner = await newSignedInPerson(clubId, { role: "owner" });

    const result = await owner.client.schema("api").rpc("add_field", {
      request_id: rid(),
      name: "Futsal Arena",
      map_url: "http://x",
    });

    expectRefused(result, "invalid_input");
  });

  it("refuses a player (AC-15)", async () => {
    const clubId = await newClub();
    const player = await newSignedInPerson(clubId);

    const result = await player.client.schema("api").rpc("add_field", {
      request_id: rid(),
      name: "Players field",
    });

    expectRefused(result, "not_allowed");
  });
});

describe("api.create_game (AC-1, AC-2)", () => {
  it("makes a game with its spots laid out by app.spot_roles", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();

    const gameId = await ownerGame(owner, fieldId, { player_limit: 16 });

    const game = await readGame(gameId);
    expect(game).toMatchObject({
      club_id: clubId,
      name: null,
      status: "open",
      version: 1,
      price_sen: 1500,
      field_cost_sen: null,
      player_limit: 16,
      series_id: null,
    });
    // Spot roles row: 7 a side, 2-3-1, 16 spots.
    const spots = await readSpots(gameId);
    expect(spots.map((spot) => spot.role)).toEqual([
      "keeper",
      "defender",
      "defender",
      "midfielder",
      "midfielder",
      "midfielder",
      "forward",
      "keeper",
      "defender",
      "defender",
      "midfielder",
      "midfielder",
      "midfielder",
      "forward",
      "any",
      "any",
    ]);
    expect(spots.every((spot) => spot.status === "open")).toBe(true);
    expect(
      spots.map((spot) => ({ slotNo: spot.slot_no, role: spot.role })),
    ).toEqual(spotRoles(7, "2-3-1", 16, true));
  });

  it("makes every spot any when positions do not matter", async () => {
    const { owner, fieldId } = await clubWithOwner();

    const gameId = await ownerGame(owner, fieldId, {
      positions_matter: false,
    });

    const spots = await readSpots(gameId);
    expect(spots).toHaveLength(14);
    expect(spots.every((spot) => spot.role === "any")).toBe(true);
  });

  it("stores 06:00 club time as 22:00 UTC the day before (starts_at row)", async () => {
    const { owner, fieldId } = await clubWithOwner();
    const date = clubDate(4);

    const gameId = await ownerGame(owner, fieldId, {
      local_date: date,
      local_start: "06:00",
    });

    const game = await readGame(gameId);
    expect(new Date(game.starts_at).toISOString()).toBe(
      `${addDays(date, -1)}T22:00:00.000Z`,
    );
  });

  it("stores a trimmed name and a field cost of 0 as 0 (money rows)", async () => {
    const { owner, fieldId } = await clubWithOwner();

    const gameId = await ownerGame(owner, fieldId, {
      name: "  Friday futsal ",
      field_cost_sen: 0,
    });

    expect(await readGame(gameId)).toMatchObject({
      name: "Friday futsal",
      field_cost_sen: 0,
    });
  });

  it("makes one game for a repeated request id (AC-4)", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    const args = gameArgs(fieldId);

    const first = must(await createGame(owner.client, args));
    const second = must(await createGame(owner.client, args));

    expect(second).toEqual(first);
    const games = must(
      await system.from("games").select("id").eq("club_id", clubId),
    );
    expect(games).toHaveLength(1);
  });
});

describe("api.create_game refusals (AC-3)", () => {
  it.each([
    ["a start off the quarter hour", { local_start: "21:10" }],
    ["a start before 6:00", { local_start: "05:45" }],
    ["a length of 100 minutes", { duration_minutes: 100 }],
    ["a price above 9999.99", { price_sen: 1_000_000 }],
    ["a negative price", { price_sen: -1 }],
    ["a date that does not exist", { local_date: "2027-02-30" }],
    ["10 players per side", { players_per_side: 10, player_limit: 20 }],
    ["a 61 letter name", { name: "a".repeat(61) }],
  ] as const)("refuses %s with invalid_input", async (_label, changes) => {
    const { owner, fieldId } = await clubWithOwner();

    const result = await createGame(owner.client, gameArgs(fieldId, changes));

    expectRefused(result, "invalid_input");
  });

  it("refuses a formation that does not fit the format", async () => {
    const { owner, fieldId } = await clubWithOwner();

    const result = await createGame(
      owner.client,
      gameArgs(fieldId, { formation: "4-4-2" }),
    );

    expectRefused(result, "invalid_formation");
  });

  it.each([13, 22])("refuses %i spots on 7 a side", async (playerLimit) => {
    const { owner, fieldId } = await clubWithOwner();

    const result = await createGame(
      owner.client,
      gameArgs(fieldId, { player_limit: playerLimit }),
    );

    expectRefused(result, "invalid_spot_count");
  });

  it("refuses a start that has passed (database now() row)", async () => {
    const { owner, fieldId } = await clubWithOwner();

    const result = await createGame(
      owner.client,
      gameArgs(fieldId, { local_date: clubDate(-1) }),
    );

    expectRefused(result, "start_in_past");
  });

  it("refuses a field of another club as not found (club_id row)", async () => {
    const { owner } = await clubWithOwner();
    const other = await clubWithOwner();

    const result = await createGame(owner.client, gameArgs(other.fieldId));

    expectRefused(result, "field_not_found");
  });

  it("refuses an archived field", async () => {
    const { owner, fieldId } = await clubWithOwner();
    must(
      await system
        .from("fields")
        .update({ archived_at: new Date().toISOString() })
        .eq("id", fieldId),
    );

    const result = await createGame(owner.client, gameArgs(fieldId));

    expectRefused(result, "field_not_found");
  });
});

describe("who may make and change games (AC-15)", () => {
  it("refuses a player, and makes no game", async () => {
    const { clubId, fieldId } = await clubWithOwner();
    const player = await newSignedInPerson(clubId);

    const result = await createGame(player.client, gameArgs(fieldId));

    expectRefused(result, "not_allowed");
    const games = must(
      await system.from("games").select("id").eq("club_id", clubId),
    );
    expect(games).toEqual([]);
  });

  it("refuses a player who tries to edit or cancel a game", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);
    const player = await newSignedInPerson(clubId);

    const update = await player.client
      .schema("api")
      .rpc("update_game", updateArgs(gameId, 1, created, { price_sen: 0 }));
    const cancel = await player.client.schema("api").rpc("cancel_game", {
      request_id: rid(),
      game_id: gameId,
      stop_series: false,
    });

    expectRefused(update, "not_allowed");
    expectRefused(cancel, "not_allowed");
    expect(await readGame(gameId)).toMatchObject({
      status: "open",
      price_sen: 1500,
      version: 1,
    });
  });

  it("lets a helper with the games power make a game, and not one without it", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    const withGames = await newSignedInPerson(clubId, { role: "helper" });
    const withoutGames = await newSignedInPerson(clubId, { role: "helper" });
    for (const [helper, powers] of [
      [withGames, ["games"]],
      [withoutGames, ["players"]],
    ] as const) {
      must(
        await owner.client.schema("api").rpc("set_helper_powers", {
          request_id: rid(),
          member_id: helper.memberId,
          powers: [...powers],
        }),
      );
    }

    const allowed = await createGame(withGames.client, gameArgs(fieldId));
    const refused = await createGame(withoutGames.client, gameArgs(fieldId));

    expect(allowed.error).toBeNull();
    expectRefused(refused, "not_allowed");
  });

  it("does not let a visitor call the wrapper at all", async () => {
    const { clubId, fieldId } = await clubWithOwner();

    const result = await createGame(visitorClient(), gameArgs(fieldId));

    expect(result.error).not.toBeNull();
    const games = must(
      await system.from("games").select("id").eq("club_id", clubId),
    );
    expect(games).toEqual([]);
  });

  it("refuses the owner of one club in another club's game", async () => {
    const first = await clubWithOwner();
    const second = await clubWithOwner();
    const created = gameArgs(second.fieldId);
    const gameId = await ownerGame(second.owner, second.fieldId, created);

    const result = await first.owner.client
      .schema("api")
      .rpc("update_game", updateArgs(gameId, 1, created, { price_sen: 0 }));

    expectRefused(result, "not_allowed");
  });
});

describe("api.update_game (AC-6, AC-7)", () => {
  it("saves a change and raises the version by one", async () => {
    const { owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);

    const result = must(
      await owner.client
        .schema("api")
        .rpc(
          "update_game",
          updateArgs(gameId, 1, created, { price_sen: 2000 }),
        ),
    );

    expect(result).toMatchObject({ game_id: gameId, version: 2 });
    expect(await readGame(gameId)).toMatchObject({
      price_sen: 2000,
      version: 2,
    });
  });

  it("refuses a save made from an old version with game_changed", async () => {
    const { owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);
    must(
      await owner.client
        .schema("api")
        .rpc(
          "update_game",
          updateArgs(gameId, 1, created, { price_sen: 2000 }),
        ),
    );

    const stale = await owner.client
      .schema("api")
      .rpc("update_game", updateArgs(gameId, 1, created, { price_sen: 900 }));

    expectRefused(stale, "game_changed");
    expect(await readGame(gameId)).toMatchObject({ price_sen: 2000 });
  });

  it("keeps the version when a booking is made, so a booking never makes an edit stale", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);
    await book(clubId, gameId, [1]);

    const result = await owner.client
      .schema("api")
      .rpc("update_game", updateArgs(gameId, 1, created, { price_sen: 2000 }));

    expect(result.error).toBeNull();
  });

  it("locks players per side once anyone is booked", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);
    await book(clubId, gameId, [1]);

    const result = await owner.client.schema("api").rpc(
      "update_game",
      updateArgs(gameId, 1, created, {
        players_per_side: 11,
        formation: "4-4-2",
        player_limit: 22,
      }),
    );

    expectRefused(result, "format_locked");
  });

  it("lets players per side change while nobody is booked", async () => {
    const { owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);

    must(
      await owner.client.schema("api").rpc(
        "update_game",
        updateArgs(gameId, 1, created, {
          players_per_side: 11,
          formation: "4-4-2",
          player_limit: 24,
        }),
      ),
    );

    const spots = await readSpots(gameId);
    expect(spots.filter((spot) => spot.status === "open")).toHaveLength(24);
    expect(spots.slice(22).map((spot) => spot.role)).toEqual(["any", "any"]);
  });

  it("drops nobody when the formation changes with players booked", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);
    // The keeper, a defender and the forward of the first side.
    await book(clubId, gameId, [1, 2, 7]);
    const before = await activeBookings(gameId);

    must(
      await owner.client
        .schema("api")
        .rpc(
          "update_game",
          updateArgs(gameId, 1, created, { formation: "3-2-1" }),
        ),
    );

    const after = await activeBookings(gameId);
    expect(after.map((row) => row.personId).toSorted()).toEqual(
      before.map((row) => row.personId).toSorted(),
    );
    expect(new Set(after.map((row) => row.slotNo)).size).toBe(3);
    expect(after.every((row) => row.spotStatus === "open")).toBe(true);
    // In 3-2-1 slot 1 is still the keeper and slot 2 a defender: they stay.
    const slots = after.map((row) => row.slotNo);
    expect(slots).toContain(1);
    expect(slots).toContain(2);
  });

  it("moves a booking down when spots go below its slot, and closes the spots above", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId, { player_limit: 16 });
    const gameId = await ownerGame(owner, fieldId, created);
    await book(clubId, gameId, [16]);

    must(
      await owner.client
        .schema("api")
        .rpc(
          "update_game",
          updateArgs(gameId, 1, created, { player_limit: 14 }),
        ),
    );

    const [moved] = await activeBookings(gameId);
    expect(moved?.slotNo).toBeLessThanOrEqual(14);
    expect(moved?.spotStatus).toBe("open");
    const spots = await readSpots(gameId);
    expect(spots.filter((spot) => spot.slot_no > 14)).toEqual([
      expect.objectContaining({ slot_no: 15, status: "closed" }),
      expect.objectContaining({ slot_no: 16, status: "closed" }),
    ]);
  });

  it("refuses fewer spots than players booked", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId, { player_limit: 21 });
    const gameId = await ownerGame(owner, fieldId, created);
    await book(
      clubId,
      gameId,
      Array.from({ length: 15 }, (_, i) => i + 1),
    );

    const result = await owner.client
      .schema("api")
      .rpc("update_game", updateArgs(gameId, 1, created, { player_limit: 14 }));

    expectRefused(result, "spots_below_booked");
    expect(await activeBookings(gameId)).toHaveLength(15);
  });

  it("refuses an edit after the start with game_started (database now() row)", async () => {
    const { owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);
    await moveStartToPast(gameId, 0.01);

    const update = await owner.client
      .schema("api")
      .rpc("update_game", updateArgs(gameId, 1, created, { price_sen: 0 }));
    const cancel = await owner.client.schema("api").rpc("cancel_game", {
      request_id: rid(),
      game_id: gameId,
      stop_series: false,
    });

    expectRefused(update, "game_started");
    expectRefused(cancel, "game_started");
  });

  it("refuses moving a game to a start that has passed", async () => {
    const { owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);

    const result = await owner.client
      .schema("api")
      .rpc(
        "update_game",
        updateArgs(gameId, 1, created, { local_date: clubDate(-1) }),
      );

    expectRefused(result, "start_in_past");
  });

  it("refuses an unknown game", async () => {
    const { owner, fieldId } = await clubWithOwner();

    const result = await owner.client
      .schema("api")
      .rpc("update_game", updateArgs(rid(), 1, gameArgs(fieldId)));

    expectRefused(result, "game_not_found");
  });
});

describe("api.cancel_game (AC-8)", () => {
  it("cancels once, leaves bookings as they are, and refuses a second cancel", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);
    await book(clubId, gameId, [1, 2]);
    const cancel = () =>
      owner.client.schema("api").rpc("cancel_game", {
        request_id: rid(),
        game_id: gameId,
        stop_series: false,
      });

    must(await cancel());
    const second = await cancel();

    expectRefused(second, "game_not_open");
    expect(await readGame(gameId)).toMatchObject({
      status: "cancelled",
      version: 2,
    });
    expect(await activeBookings(gameId)).toHaveLength(2);
  });

  it("refuses an edit of a cancelled game", async () => {
    const { owner, fieldId } = await clubWithOwner();
    const created = gameArgs(fieldId);
    const gameId = await ownerGame(owner, fieldId, created);
    must(
      await owner.client.schema("api").rpc("cancel_game", {
        request_id: rid(),
        game_id: gameId,
        stop_series: false,
      }),
    );

    const result = await owner.client
      .schema("api")
      .rpc("update_game", updateArgs(gameId, 2, created, { price_sen: 0 }));

    expectRefused(result, "game_not_open");
  });
});

describe("weekly games (AC-9, AC-10)", () => {
  async function weeklyGame(localDate = nextWeekday(7)) {
    const club = await clubWithOwner();
    const created = gameArgs(club.fieldId, {
      local_date: localDate,
      repeat_weekly: true,
    });
    const gameId = await ownerGame(club.owner, club.fieldId, created);
    const game = await readGame(gameId);
    return { ...club, created, gameId, seriesId: game.series_id ?? "" };
  }

  it("stores a Sunday 21:00 game as weekday 7 at 21:00 (series row)", async () => {
    const { seriesId } = await weeklyGame(nextWeekday(7));

    expect(await readSeries(seriesId)).toMatchObject({
      weekday: 7,
      start_time: "21:00:00",
      price_sen: 1500,
      stopped_at: null,
    });
  });

  it("writes a change to the series only when asked", async () => {
    const { owner, created, gameId, seriesId } = await weeklyGame();

    must(
      await owner.client
        .schema("api")
        .rpc(
          "update_game",
          updateArgs(gameId, 1, created, { price_sen: 1800 }),
        ),
    );
    expect((await readSeries(seriesId)).price_sen).toBe(1500);

    must(
      await owner.client.schema("api").rpc(
        "update_game",
        updateArgs(gameId, 2, created, {
          price_sen: 2000,
          apply_to: "series",
        }),
      ),
    );
    expect((await readSeries(seriesId)).price_sen).toBe(2000);
  });

  it("stops the series when repeat is switched off", async () => {
    const { owner, created, gameId, seriesId } = await weeklyGame();

    must(
      await owner.client
        .schema("api")
        .rpc(
          "update_game",
          updateArgs(gameId, 1, created, { repeat_weekly: false }),
        ),
    );

    expect((await readSeries(seriesId)).stopped_at).not.toBeNull();
  });

  it("cancels only this week, or this week and the weekly game", async () => {
    const onlyThisWeek = await weeklyGame();
    const andSeries = await weeklyGame();

    for (const [weekly, stopSeries] of [
      [onlyThisWeek, false],
      [andSeries, true],
    ] as const) {
      must(
        await weekly.owner.client.schema("api").rpc("cancel_game", {
          request_id: rid(),
          game_id: weekly.gameId,
          stop_series: stopSeries,
        }),
      );
    }

    expect((await readSeries(onlyThisWeek.seriesId)).stopped_at).toBeNull();
    expect((await readSeries(andSeries.seriesId)).stopped_at).not.toBeNull();
  });

  it("stops a series once, then answers series_not_running", async () => {
    const { owner, gameId } = await weeklyGame();
    const stop = () =>
      owner.client
        .schema("api")
        .rpc("stop_series", { request_id: rid(), game_id: gameId });

    must(await stop());

    expectRefused(await stop(), "series_not_running");
  });

  it("opens no new game while the latest one has not ended (tick row)", async () => {
    const { seriesId } = await weeklyGame();

    await db.query("select app.open_series_games()");

    const games = must(
      await system.from("games").select("id").eq("series_id", seriesId),
    );
    expect(games).toHaveLength(1);
  });

  it("opens exactly one next game after the latest has ended, even run twice (tick row)", async () => {
    const { gameId, seriesId } = await weeklyGame(nextWeekday(7));
    await moveStartToPast(gameId, 21);

    await db.query("select app.open_series_games()");
    await db.query("select app.open_series_games()");

    const games = must(
      await system
        .from("games")
        .select("id, starts_at, price_sen, player_limit, status")
        .eq("series_id", seriesId)
        .neq("id", gameId),
    );
    expect(games).toHaveLength(1);
    const [next] = games;
    expect(new Date(next?.starts_at ?? 0).getTime()).toBeGreaterThan(
      Date.now(),
    );
    const local = localParts(next?.starts_at ?? "", KL);
    expect(local.isoWeekday).toBe(7);
    expect(local.time).toBe("21:00");
    expect(next).toMatchObject({
      price_sen: 1500,
      player_limit: 14,
      status: "open",
    });
    const spots = await readSpots(next?.id ?? "");
    expect(spots.filter((spot) => spot.status === "open")).toHaveLength(14);
  });

  it("opens nothing for a stopped series", async () => {
    const { owner, gameId, seriesId } = await weeklyGame();
    must(
      await owner.client
        .schema("api")
        .rpc("stop_series", { request_id: rid(), game_id: gameId }),
    );
    await moveStartToPast(gameId, 21);

    await db.query("select app.open_series_games()");

    const games = must(
      await system.from("games").select("id").eq("series_id", seriesId),
    );
    expect(games).toHaveLength(1);
  });
});
