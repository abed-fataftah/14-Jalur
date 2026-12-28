import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toActivityChange } from "@/features/activity/schemas";
import { newPerson, newSignedInPerson } from "./accounts";
import {
  adminRemove,
  book,
  clubWithGame,
  clubWithOwner,
  databaseClient,
  insertActivity,
  newHelper,
  newOwnerGame,
  newPlayer,
  peopleOf,
  undo,
} from "./activity";
import { systemClient } from "./clients";
import { expectRefused, must, newClub, pay, rid } from "./fixtures";

// Spec 0007: reading the record through api.system_list_activity, as the
// server calls it with the caller's person (AC-3 to AC-5), merges that never
// touch it (AC-14), names read at display time and shapes checked on write
// (AC-15), the imported history (AC-13), and the grants (AC-16).

const db = databaseClient();
const system = systemClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

type ReadRow = {
  readonly id: string;
  readonly created_at: string;
  readonly action: string;
  readonly area: string;
  readonly actor_kind: string;
  readonly people: readonly {
    person_id: string;
    display_name: string | null;
    last4: string | null;
  }[];
  readonly original: { action: string } | null;
  readonly undone: { actor_name: string | null; created_at: string } | null;
  readonly can_undo: boolean;
};

type ReadArgs = {
  readonly gameId?: string;
  readonly familyPersonId?: string;
  readonly area?: string;
  readonly actor?: string;
  readonly after?: { readonly createdAt: string; readonly id: string };
  readonly maxRows?: number;
};

/** The record as this viewer reads it. */
async function read(
  viewerPersonId: string,
  clubId: string,
  args: ReadArgs = {},
): Promise<readonly ReadRow[]> {
  return must(
    await system.schema("api").rpc("system_list_activity", {
      viewer_person_id: viewerPersonId,
      club_id: clubId,
      game_id: args.gameId,
      family_person_id: args.familyPersonId,
      area: args.area,
      actor_filter: args.actor,
      after_created_at: args.after?.createdAt,
      after_id: args.after?.id,
      max_rows: args.maxRows,
    }),
  ) as unknown as readonly ReadRow[];
}

function areasOf(rows: readonly ReadRow[]): readonly string[] {
  return [...new Set(rows.map((row) => row.area))].toSorted();
}

/**
 * A club with a row in every area: a removal (bookings), the game and field
 * (games), a role change (owner), a sign up like member row (players), a
 * transfer (payments) and a cash payment (cash).
 */
async function clubWithEveryArea() {
  const club = await clubWithGame();
  const player = await newPlayer(club.clubId);
  const { bookingId } = await book(player.client, club.gameId, 2);
  const removed = await adminRemove(club.owner.client, bookingId);
  must(
    await club.owner.client.schema("api").rpc("set_role", {
      request_id: rid(),
      member_id: player.memberId,
      role: "helper",
    }),
  );
  await insertActivity(db, {
    clubId: club.clubId,
    action: "member_joined",
    area: "players",
    actorKind: "person",
    actorPersonId: player.personId,
    after: { member_kind: "account", claimed: false },
    people: [player.personId],
  });
  const cashier = await newPerson(club.clubId, { role: "helper" });
  await pay(club.clubId, player.personId, 500);
  await pay(club.clubId, player.personId, 700, {
    method: "cash",
    receivedByPersonId: cashier.personId,
  });
  return { ...club, player, removed };
}

describe("who reads which rows (AC-3)", () => {
  let club: Awaited<ReturnType<typeof clubWithEveryArea>>;

  beforeAll(async () => {
    club = await clubWithEveryArea();
  });

  it("gives the owner every area", async () => {
    expect(areasOf(await read(club.owner.personId, club.clubId))).toEqual([
      "bookings",
      "cash",
      "games",
      "owner",
      "payments",
      "players",
    ]);
  });

  it("gives a bookings helper only booking rows, which they may undo", async () => {
    const helper = await newHelper(db, club.clubId, ["bookings"]);

    const rows = await read(helper.personId, club.clubId);

    expect(areasOf(rows)).toEqual(["bookings"]);
    expect(rows.find((row) => row.id === club.removed)?.can_undo).toBe(true);
  });

  it("gives a games helper no booking rows", async () => {
    const helper = await newHelper(db, club.clubId, ["games"]);

    expect(areasOf(await read(helper.personId, club.clubId))).toEqual([
      "games",
    ]);
  });

  it("gives a payments helper transfers but not cash", async () => {
    const helper = await newHelper(db, club.clubId, ["payments"]);

    const rows = await read(helper.personId, club.clubId);

    expect(areasOf(rows)).toEqual(["payments"]);
    expect(rows.map((row) => row.action)).toContain("payment_recorded");
  });

  it("gives a helper whose power was revoked nothing more of that area", async () => {
    const helper = await newHelper(db, club.clubId, ["bookings"]);
    await db.query(
      "update public.helper_powers set revoked_at = now() where member_id = $1",
      [helper.memberId],
    );

    expect(await read(helper.personId, club.clubId)).toEqual([]);
  });

  it("gives a player, a blocked helper and a stranger nothing", async () => {
    const player = await newPerson(club.clubId);
    const blocked = await newPerson(club.clubId, {
      role: "helper",
      status: "blocked",
    });
    await db.query(
      "insert into public.helper_powers (club_id, member_id, power) values ($1, $2, 'bookings')",
      [club.clubId, blocked.memberId],
    );
    const stranger = await newPerson(await newClub());

    for (const viewer of [player, blocked, stranger]) {
      expect(await read(viewer.personId, club.clubId)).toEqual([]);
    }
  });

  it("gives nothing for an area the viewer does not read, even when asked for it", async () => {
    const helper = await newHelper(db, club.clubId, ["bookings"]);

    expect(
      await read(helper.personId, club.clubId, { area: "payments" }),
    ).toEqual([]);
  });

  it("filters the owner's read to one area", async () => {
    expect(
      areasOf(await read(club.owner.personId, club.clubId, { area: "cash" })),
    ).toEqual(["cash"]);
  });
});

describe("the game section (AC-5)", () => {
  it("shows a booking charge on its game to the owner and a payments helper, never to a bookings helper", async () => {
    const { clubId, owner, gameId } = await clubWithGame();
    const player = await newPlayer(clubId);
    const { bookingId } = await book(player.client, gameId, 5);
    const charged = must(
      await system.schema("api").rpc("system_add_charge", {
        request_id: rid(),
        club_id: clubId,
        person_id: player.personId,
        pot: "social",
        kind: "booking",
        amount_sen: 300,
        booking_id: bookingId,
      }),
    ) as { activity_id: string };
    const payments = await newHelper(db, clubId, ["payments"]);
    const bookings = await newHelper(db, clubId, ["bookings"]);

    const ids = async (viewer: string) =>
      (await read(viewer, clubId, { gameId })).map((row) => row.id);

    expect(await ids(owner.personId)).toContain(charged.activity_id);
    expect(await ids(payments.personId)).toContain(charged.activity_id);
    expect(await ids(bookings.personId)).not.toContain(charged.activity_id);
  });

  it("holds only the rows of that game", async () => {
    const { clubId, owner, fieldId, gameId } = await clubWithGame();
    const otherGame = await newOwnerGame(owner.client, fieldId);
    const player = await newPlayer(clubId);
    await book(player.client, gameId, 1);
    await book(player.client, otherGame, 1);

    const rows = await read(owner.personId, clubId, { gameId });

    const games = await db.query<{ game_id: string }>(
      "select distinct game_id from public.activity where id = any ($1::uuid[])",
      [rows.map((row) => row.id)],
    );
    expect(games.rows).toEqual([{ game_id: gameId }]);
  });
});

describe("paging (AC-4)", () => {
  /** A fresh club with this many system rows, and its owner. */
  async function clubWithRows(count: number) {
    const { clubId, owner } = await clubWithOwner();
    await db.query(
      `insert into public.activity (club_id, action, area, actor_kind, after)
       select $1, 'field_added', 'games', 'system',
              jsonb_build_object('field_id', gen_random_uuid())
         from generate_series(1, $2)`,
      [clubId, count],
    );
    return { clubId, owner };
  }

  /** Reads every page of 30; gives each page's rows as shown. */
  async function pages(viewer: string, clubId: string) {
    const shown: (readonly ReadRow[])[] = [];
    let after: { createdAt: string; id: string } | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const rows = await read(viewer, clubId, { after, maxRows: 30 });
      const page = rows.slice(0, 30);
      shown.push(page);
      if (rows.length <= 30) {
        return shown;
      }
      const last = page.at(-1);
      after = { createdAt: last?.created_at ?? "", id: last?.id ?? "" };
    }
    return shown;
  }

  it("returns at most max_rows plus one, newest first", async () => {
    // Two from the owner's own field: 31 is one more than a page of 30.
    const { clubId, owner } = await clubWithRows(40);

    const rows = await read(owner.personId, clubId, { maxRows: 30 });

    expect(rows).toHaveLength(31);
    // The newest 31 of the club, by (created_at, id) at full precision.
    const newest = await db.query<{ id: string }>(
      `select id from public.activity where club_id = $1
        order by created_at desc, id desc limit 31`,
      [clubId],
    );
    expect(rows.map((row) => row.id)).toEqual(newest.rows.map((row) => row.id));
  });

  it("pages 74 rows plus the owner's field into 30, 30 and 15 with no repeats", async () => {
    const { clubId, owner } = await clubWithRows(74);

    const shown = await pages(owner.personId, clubId);

    expect(shown.map((page) => page.length)).toEqual([30, 30, 15]);
    const ids = shown.flat().map((row) => row.id);
    expect(new Set(ids).size).toBe(75);
  });

  it("shows no row twice when a new one arrives between pages", async () => {
    const { clubId, owner } = await clubWithRows(44);
    const first = await read(owner.personId, clubId, { maxRows: 30 });
    const last = first[29];
    await insertActivity(db, {
      clubId,
      action: "field_added",
      area: "games",
      actorKind: "system",
      after: { field_id: crypto.randomUUID() },
    });

    const second = await read(owner.personId, clubId, {
      maxRows: 30,
      after: { createdAt: last?.created_at ?? "", id: last?.id ?? "" },
    });

    const firstIds = new Set(first.slice(0, 30).map((row) => row.id));
    expect(second).toHaveLength(15);
    expect(second.filter((row) => firstIds.has(row.id))).toEqual([]);
  });

  it("gives exactly 60 rows two full pages and no third", async () => {
    const { clubId, owner } = await clubWithRows(59);

    const shown = await pages(owner.personId, clubId);

    expect(shown.map((page) => page.length)).toEqual([30, 30]);
  });
});

describe("who did it (AC-4)", () => {
  it("filters to one person, to the system, or to before records began", async () => {
    const { clubId, owner, gameId } = await clubWithGame();
    const player = await newPlayer(clubId);
    await book(player.client, gameId, 3);
    await pay(clubId, player.personId, 400);
    await insertActivity(db, {
      clubId,
      action: "booking_placed",
      area: "bookings",
      actorKind: "unknown",
      gameId,
      after: { slot_no: 9 },
      imported: true,
    });

    const kinds = async (actor: string) => [
      ...new Set(
        (await read(owner.personId, clubId, { actor })).map(
          (row) => row.actor_kind,
        ),
      ),
    ];
    const byPlayer = await read(owner.personId, clubId, {
      actor: player.personId,
    });

    expect(await kinds("system")).toEqual(["system"]);
    expect(await kinds("unknown")).toEqual(["unknown"]);
    expect(byPlayer.map((row) => row.action)).toEqual(["booking_placed"]);
  });

  it("refuses a who filter that is neither a person, system nor unknown", async () => {
    const { clubId, owner } = await clubWithOwner();

    expectRefused(
      await system.schema("api").rpc("system_list_activity", {
        viewer_person_id: owner.personId,
        club_id: clubId,
        actor_filter: "everyone",
      }),
      "invalid_input",
    );
  });
});

describe("a row's state: undone, and the undo of (AC-4, AC-11)", () => {
  it("marks the original with who undid it and the undo row with its original", async () => {
    const { clubId, owner, gameId } = await clubWithGame();
    const player = await newPlayer(clubId);
    const { bookingId } = await book(player.client, gameId, 6);
    const removed = await adminRemove(owner.client, bookingId);
    const done = must(await undo(owner.client, removed)) as {
      undo_activity_id: string;
    };

    const rows = await read(owner.personId, clubId, { gameId });

    const original = rows.find((row) => row.id === removed);
    const undoRow = rows.find((row) => row.id === done.undo_activity_id);
    expect(original?.undone?.actor_name).toBe(owner.displayName);
    expect(original?.can_undo).toBe(false);
    expect(undoRow?.original?.action).toBe("booking_ended");
    expect(undoRow?.can_undo).toBe(false);
  });

  it("offers no undo on a booking row once the game has ended (AC-6)", async () => {
    const { clubId, owner, gameId } = await clubWithGame();
    const player = await newPlayer(clubId);
    const { bookingId } = await book(player.client, gameId, 6);
    const removed = await adminRemove(owner.client, bookingId);
    must(
      await system
        .from("games")
        .update({
          starts_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        })
        .eq("id", gameId),
    );

    const rows = await read(owner.personId, clubId, { gameId });

    expect(rows.find((row) => row.id === removed)?.can_undo).toBe(false);
  });
});

describe("names are read at display time (AC-15)", () => {
  it("follows a rename of the member's display name", async () => {
    const { clubId, owner, gameId } = await clubWithGame();
    const player = await newPlayer(clubId);
    const { activityId } = await book(player.client, gameId, 7);
    must(
      await system
        .from("club_members")
        .update({ display_name: "Renamed Later" })
        .eq("id", player.memberId),
    );

    const rows = await read(owner.personId, clubId, { gameId });

    const row = rows.find((one) => one.id === activityId);
    expect(row?.people).toEqual([
      {
        person_id: player.personId,
        display_name: "Renamed Later",
        last4: player.phone?.slice(-4),
      },
    ]);
  });
});

describe("merges never touch the record (AC-14, AC-5)", () => {
  it("keeps every row and its people, reads the whole family while merged, and each person's own after the undo", async () => {
    const { clubId, owner, fieldId, gameId } = await clubWithGame();
    const otherGame = await newOwnerGame(owner.client, fieldId);
    const walkUp = await newPerson(clubId, { kind: "walk_up", phone: null });
    const real = await newSignedInPerson(clubId);
    const realBooked = await book(real.client, gameId, 2);
    const walkUpAdded = must(
      await owner.client.schema("api").rpc("admin_add_booking", {
        request_id: rid(),
        game_id: otherGame,
        slot_no: 3,
        person_id: walkUp.personId,
      }),
    ) as { activity_id: string };
    const snapshot = async () => ({
      real: await peopleOf(db, realBooked.activityId),
      walkUp: await peopleOf(db, walkUpAdded.activity_id),
    });
    const before = await snapshot();

    const merged = must(
      await owner.client.schema("api").rpc("merge_people", {
        request_id: rid(),
        keep_person_id: walkUp.personId,
        merge_person_id: real.personId,
      }),
    ) as { merge_id: string };

    expect(await snapshot()).toEqual(before);
    const family = await read(owner.personId, clubId, {
      familyPersonId: walkUp.personId,
    });
    const familyIds = family.map((row) => row.id);
    expect(familyIds).toContain(realBooked.activityId);
    expect(familyIds).toContain(walkUpAdded.activity_id);
    // The merged away person reads with the kept person's name.
    const realRow = family.find((row) => row.id === realBooked.activityId);
    expect(realRow?.people[0]?.display_name).toBe(walkUp.displayName);
    // Who did it matches the whole family too.
    const byKept = await read(owner.personId, clubId, {
      actor: walkUp.personId,
    });
    expect(byKept.map((row) => row.id)).toContain(realBooked.activityId);

    must(
      await owner.client
        .schema("api")
        .rpc("undo_merge", { request_id: rid(), merge_id: merged.merge_id }),
    );

    expect(await snapshot()).toEqual(before);
    const walkUpOwn = (
      await read(owner.personId, clubId, { familyPersonId: walkUp.personId })
    ).map((row) => row.id);
    const realOwn = (
      await read(owner.personId, clubId, { familyPersonId: real.personId })
    ).map((row) => row.id);
    expect(walkUpOwn).toContain(walkUpAdded.activity_id);
    expect(walkUpOwn).not.toContain(realBooked.activityId);
    expect(realOwn).toContain(realBooked.activityId);
    expect(realOwn).not.toContain(walkUpAdded.activity_id);
  });
});

describe("shapes are checked on write (AC-15)", () => {
  async function record(action: string, after: Record<string, unknown>) {
    const clubId = await newClub();
    return db
      .query(
        `select app.record_activity(
           row('system', null)::app.actor, $1, $2, null, null, null, null,
           null, null, '{}'::jsonb, $3::jsonb, null, '{}'::uuid[])`,
        [clubId, action, after],
      )
      .then(
        () => "recorded",
        (error: Error) => error.message,
      );
  }

  it("refuses an action the record does not know", async () => {
    expect(await record("booking_teleported", {})).toBe("invalid_input");
  });

  it("refuses a known action missing a key its shape needs", async () => {
    expect(await record("field_added", {})).toBe("invalid_input");
  });

  it("records a known action with its keys", async () => {
    expect(await record("field_added", { field_id: crypto.randomUUID() })).toBe(
      "recorded",
    );
  });
});

describe("the imported history (AC-13)", () => {
  it("keeps every imported row free of a request, empty before except powers, and never undoable", async () => {
    const result = await db.query<{
      id: string;
      action: string;
      request_id: string | null;
      before: Record<string, unknown>;
      undoable: boolean;
    }>(
      `select a.id, a.action, a.request_id, a.before,
              app.activity_undoable(a, row('person', m.person_id)::app.actor) as undoable
         from public.activity a
         left join public.club_members m
           on m.club_id = a.club_id and m.role = 'owner'
        where a.imported`,
    );

    for (const row of result.rows) {
      expect(row.request_id).toBeNull();
      expect(row.undoable).toBe(false);
      if (row.action !== "powers_changed") {
        expect(row.before).toEqual({});
      }
    }
  });

  it("parses every imported row to a change, never the fallback", async () => {
    const result = await db.query<{
      action: string;
      before: unknown;
      after: unknown;
    }>("select action, before, after from public.activity where imported");

    const unreadable = result.rows.filter(
      (row) =>
        toActivityChange(row.action, row.before, row.after, undefined, true) ===
        undefined,
    );
    expect(unreadable).toEqual([]);
  });

  it("never imports the same booking, game, member, charge or payment twice", async () => {
    const result = await db.query<{ action: string; subject: string }>(
      `select a.action,
              coalesce(a.booking_id, a.charge_id, a.payment_id, a.member_id, a.game_id)::text as subject
         from public.activity a
        where a.imported
          and a.action in ('booking_placed', 'booking_ended', 'game_created', 'game_opened',
                           'member_joined', 'charge_added', 'charge_reversed',
                           'payment_recorded', 'payment_reversed')
          and exists (
            select 1 from public.activity l
             where not l.imported
               and l.action = a.action
               and coalesce(l.booking_id, l.charge_id, l.payment_id, l.member_id, l.game_id)
                 = coalesce(a.booking_id, a.charge_id, a.payment_id, a.member_id, a.game_id)
          )`,
    );

    expect(result.rows).toEqual([]);
  });

  it("never imports a booking charge or its reversal on its own", async () => {
    const result = await db.query(
      `select a.id from public.activity a
         join public.charges c on c.id = a.charge_id
        where a.imported and a.action in ('charge_added', 'charge_reversed')
          and c.kind = 'booking'`,
    );

    expect(result.rows).toEqual([]);
  });
});

describe("grants (AC-16)", () => {
  async function canRun(role: string, fn: string): Promise<boolean> {
    const result = await db.query<{ ok: boolean }>(
      "select has_function_privilege($1, $2, 'execute') as ok",
      [role, fn],
    );
    return result.rows[0]?.ok ?? false;
  }

  const UNDO = "api.undo_activity(uuid, uuid, text)";
  const LIST =
    "api.system_list_activity(uuid, uuid, uuid, uuid, text, text, timestamptz, uuid, integer)";
  const RECORD =
    "app.record_activity(app.actor, uuid, text, uuid, uuid, uuid, uuid, uuid, uuid, jsonb, jsonb, text, uuid[], uuid)";

  it("lets only signed in people undo", async () => {
    expect(await canRun("authenticated", UNDO)).toBe(true);
    expect(await canRun("anon", UNDO)).toBe(false);
  });

  it("lets only the server read the record", async () => {
    expect(await canRun("service_role", LIST)).toBe(true);
    expect(await canRun("authenticated", LIST)).toBe(false);
    expect(await canRun("anon", LIST)).toBe(false);
  });

  it("lets no app role record a row directly", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(await canRun(role, RECORD)).toBe(false);
    }
  });

  it("keeps row level security on and no table rights for anon or signed in people", async () => {
    const rls = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class
        where oid in ('public.activity'::regclass, 'public.activity_people'::regclass)
        order by relname`,
    );
    expect(rls.rows).toEqual([
      { relname: "activity", relrowsecurity: true },
      { relname: "activity_people", relrowsecurity: true },
    ]);
    const rights = await db.query(
      `select grantee, table_name, privilege_type
         from information_schema.role_table_grants
        where table_schema = 'public'
          and table_name in ('activity', 'activity_people')
          and grantee in ('anon', 'authenticated')`,
    );
    expect(rights.rows).toEqual([]);
  });
});
