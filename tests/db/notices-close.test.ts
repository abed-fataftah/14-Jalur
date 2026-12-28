import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPerson } from "./accounts";
import {
  book,
  clubWithGame,
  clubWithOwner,
  databaseClient,
  newPlayer,
} from "./activity";
import { systemClient, visitorClient } from "./clients";
import { expectRefused, must, rid } from "./fixtures";
import {
  noticesOf,
  onlyNotice,
  rolledBack,
  setQuietNow,
  sweepAt,
} from "./notices";

// Spec 0009: the player's own list, count and read marks (AC-16), the two
// switches (AC-17), the daily purge and merges (AC-25), and who may see or
// hear what (AC-26). Reads and writes go through the api wrappers.

const api = systemClient().schema("api");
const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

async function clubWithNotice() {
  const club = await clubWithGame();
  await setQuietNow(db, club.clubId, true);
  const player = await newPlayer(club.clubId);
  await book(player.client, club.gameId, 3);
  const notice = await onlyNotice(db, club.clubId, "booking_received");
  return { ...club, player, notice };
}

const unread = async (personId: string, clubId: string) =>
  (
    await api.rpc("system_unread_notice_count", {
      viewer_person_id: personId,
      club_id: clubId,
    })
  ).data;

/** Copies a notice as another of the same person, with its own key and age. */
async function copyNotice(
  noticeId: string,
  options: { readonly age?: string; readonly status?: string } = {},
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `insert into public.notices (club_id, person_id, kind, "values", dedupe_key, whatsapp_status, created_at)
     select club_id, person_id, kind, "values", gen_random_uuid()::text, $2, now() - $3::interval
       from public.notices where id = $1
     returning id`,
    [noticeId, options.status ?? "sent", options.age ?? "0 seconds"],
  );
  return result.rows[0]?.id ?? "";
}

describe("the player's notices (AC-16, AC-26)", () => {
  it("counts unread ones, without those not needed or replaced", async () => {
    const { clubId, player, notice } = await clubWithNotice();
    await copyNotice(notice.id, { status: "not_needed" });
    await copyNotice(notice.id, { status: "replaced" });

    expect(await unread(player.personId, clubId)).toBe(1);
    const list = must(
      await api.rpc("system_list_my_notices", {
        viewer_person_id: player.personId,
        club_id: clubId,
      }),
    );
    expect(list.map((row) => row.id)).toEqual([notice.id]);
  });

  it("marks exactly the ids given, so a newer notice stays unread", async () => {
    const { clubId, player, notice } = await clubWithNotice();
    await copyNotice(notice.id);

    const count = await player.client
      .schema("api")
      .rpc("mark_notices_read", { notice_ids: [notice.id] });

    expect(count.data).toBe(1);
    expect(await unread(player.personId, clubId)).toBe(1);
  });

  it("never marks another person's notice", async () => {
    const { clubId, player, notice } = await clubWithNotice();
    const other = await newPlayer(clubId);

    const count = await other.client
      .schema("api")
      .rpc("mark_notices_read", { notice_ids: [notice.id] });

    expect(count.data).toBe(0);
    expect(await unread(player.personId, clubId)).toBe(1);
    const list = must(
      await api.rpc("system_list_my_notices", {
        viewer_person_id: other.personId,
        club_id: clubId,
      }),
    );
    expect(list).toHaveLength(0);
  });

  it("refuses more than one page of ids, and a visitor", async () => {
    const { player } = await clubWithNotice();
    const ids = Array.from({ length: 31 }, () => rid());

    expectRefused(
      await player.client
        .schema("api")
        .rpc("mark_notices_read", { notice_ids: ids }),
      "invalid_input",
    );
    const visitor = await visitorClient()
      .schema("api")
      .rpc("mark_notices_read", { notice_ids: [rid()] });
    expect(visitor.error).not.toBeNull();
  });

  it("pages through notices newest first with no repeats", async () => {
    const { clubId, player, notice } = await clubWithNotice();
    for (const minutes of [1, 2, 3]) {
      await copyNotice(notice.id, { age: `${minutes} minutes` });
    }
    const page = async (cursor?: { created_at: string; id: string }) =>
      must(
        await api.rpc("system_list_my_notices", {
          viewer_person_id: player.personId,
          club_id: clubId,
          after_created_at: cursor?.created_at,
          after_id: cursor?.id,
          max_rows: 2,
        }),
      );

    const first = await page();
    const second = await page(first[1]);

    const times = [...first, ...second].map((row) =>
      Date.parse(row.created_at),
    );
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(new Set([...first, ...second].map((row) => row.id)).size).toBe(4);
  });

  it("keeps the notices and templates tables closed to the browser", async () => {
    const { player } = await clubWithNotice();
    for (const table of [
      "notices",
      "notice_templates",
      "whatsapp_auto_replies",
    ] as const) {
      const result = await player.client.from(table).select("*").limit(1);
      expect(result.error?.code).toBe("42501");
    }
  });

  it("stores no phone number in any notice", async () => {
    await clubWithNotice();
    const rows = await db.query(
      `select id from public.notices where "values"::text ~ '\\+\\d{9,}' limit 1`,
    );
    expect(rows.rowCount).toBe(0);
  });
});

describe("the live signal (AC-26)", () => {
  it("lets a person hear their own channel and nobody else's", async () => {
    const { clubId, player, notice } = await clubWithNotice();
    const other = await newPlayer(clubId);
    const heard: string[] = [];
    const listen = (client: typeof player.client, who: string) =>
      new Promise<string>((resolve) => {
        client
          .channel(`person:${player.personId}`, { config: { private: true } })
          .on("broadcast", { event: "changed" }, () => void heard.push(who))
          .subscribe((status) => {
            if (status !== "CLOSED") {
              resolve(status);
            }
          });
      });
    await player.client.realtime.setAuth();
    await other.client.realtime.setAuth();

    const own = await listen(player.client, "own");
    const foreign = await listen(other.client, "other");
    await player.client
      .schema("api")
      .rpc("mark_notices_read", { notice_ids: [notice.id] });
    await expect.poll(() => heard, { timeout: 8000 }).toContain("own");

    expect(own).toBe("SUBSCRIBED");
    expect(foreign).toBe("CHANNEL_ERROR");
    expect(heard).not.toContain("other");
    await player.client.removeAllChannels();
    await other.client.removeAllChannels();
  }, 20_000);
});

describe("the two switches (AC-17)", () => {
  it("are on for a new member and saved as given", async () => {
    const { clubId } = await clubWithOwner();
    const player = await newPlayer(clubId);
    const switches = async () =>
      (
        await api.rpc("system_notice_switches", {
          viewer_person_id: player.personId,
          club_id: clubId,
        })
      ).data;
    expect(await switches()).toEqual({
      remind_games: true,
      notify_next_game: true,
    });

    must(
      await player.client.schema("api").rpc("save_notice_switches", {
        remind_games: false,
        notify_next_game: true,
      }),
    );

    expect(await switches()).toEqual({
      remind_games: false,
      notify_next_game: true,
    });
  });

  it("refuse a missing value and a visitor", async () => {
    const { clubId } = await clubWithOwner();
    const player = await newPlayer(clubId);

    expectRefused(
      await player.client.schema("api").rpc("save_notice_switches", {
        remind_games: null as unknown as boolean,
        notify_next_game: true,
      }),
      "invalid_input",
    );
    const visitor = await visitorClient()
      .schema("api")
      .rpc("save_notice_switches", {
        remind_games: true,
        notify_next_game: true,
      });
    expect(visitor.error).not.toBeNull();
  });
});

describe("the daily purge (AC-25)", () => {
  it("queues one purge per club per day from 04:00 club time", async () => {
    const { clubId } = await clubWithOwner();

    const counts = await rolledBack(db, async () => {
      const seen: number[] = [];
      for (const local of [
        "2031-03-01 03:59",
        "2031-03-01 04:00",
        "2031-03-01 15:30",
        "2031-03-02 04:00",
      ]) {
        await sweepAt(db, local, clubId);
        const jobs = await db.query(
          `select 1 from public.jobs
            where kind = 'purge_notices' and payload ->> 'club_id' = $1
              and payload ->> 'local_date' like '2031-03-%'`,
          [clubId],
        );
        seen.push(jobs.rowCount ?? 0);
      }
      return seen;
    });

    expect(counts).toEqual([0, 1, 1, 2]);
  });

  it("finds today's purge job through an index, not a read of every job", async () => {
    await clubWithOwner();

    // With table reads priced out, any read of the whole table left over
    // means no index fits the check, however small the test database is.
    const tableReads = await rolledBack(db, async () => {
      await db.query("discard plans");
      await db.query("set local enable_seqscan = off");
      const readsOfJobs = async () =>
        Number(
          (
            await db.query<{ seq_scan: string }>(
              "select seq_scan from pg_stat_xact_user_tables where schemaname = 'public' and relname = 'jobs'",
            )
          ).rows[0]?.seq_scan,
        );
      const before = await readsOfJobs();
      await db.query("select app.notice_sweep('2031-03-01 04:30+08')");
      return (await readsOfJobs()) - before;
    });

    expect(tableReads).toBe(0);
  });

  it("removes this club's notices older than 90 days and nothing else", async () => {
    const mine = await clubWithNotice();
    const theirs = await clubWithNotice();
    const kept = await copyNotice(mine.notice.id, { age: "89 days" });
    const old = await copyNotice(mine.notice.id, { age: "91 days" });
    const foreign = await copyNotice(theirs.notice.id, { age: "91 days" });

    const left = await rolledBack(db, async () => {
      await db.query(
        "insert into public.whatsapp_auto_replies (phone, last_replied_at) values ('+60999000091', now() - interval '91 days'), ('+60999000089', now() - interval '89 days')",
      );
      await db.query(
        "select app.run_database_job(jsonb_populate_record(null::public.jobs, jsonb_build_object('kind', 'purge_notices', 'payload', jsonb_build_object('club_id', $1::text))))",
        [mine.clubId],
      );
      const notices = await db.query<{ id: string }>(
        "select id from public.notices where id = any($1)",
        [[kept, old, foreign]],
      );
      const phones = await db.query<{ phone: string }>(
        "select phone from public.whatsapp_auto_replies where phone like '+609990000%'",
      );
      return {
        ids: notices.rows.map((row) => row.id).sort(),
        phones: phones.rows.map((row) => row.phone),
      };
    });

    expect(left).toEqual({
      ids: [kept, foreign].sort(),
      phones: ["+60999000089"],
    });
  });
});

describe("merges carry notices both ways (AC-25)", () => {
  it("moves them to the kept person, and back on undo, past a purged one", async () => {
    const { clubId, owner, notice } = await clubWithNotice();
    const kept = await newPlayer(clubId);
    const loser = await newPerson(clubId, { kind: "walk_up", signedIn: false });
    const asReceiver = await copyNotice(notice.id);
    const purged = await copyNotice(notice.id);
    const asSubject = await copyNotice(notice.id);
    await db.query(
      "update public.notices set person_id = $2 where id = any($1)",
      [[asReceiver, purged], loser.personId],
    );
    await db.query(
      "update public.notices set about_person_id = $2 where id = $1",
      [asSubject, loser.personId],
    );
    const pointers = async () => {
      const rows = await db.query<{
        id: string;
        person_id: string;
        about_person_id: string | null;
        dedupe_key: string;
      }>(
        "select id, person_id, about_person_id, dedupe_key from public.notices where id = any($1)",
        [[asReceiver, asSubject]],
      );
      const byId = new Map(rows.rows.map((row) => [row.id, row]));
      return {
        receiver: byId.get(asReceiver)?.person_id,
        subject: byId.get(asSubject)?.about_person_id,
        keys: rows.rows.map((row) => row.dedupe_key).sort(),
      };
    };
    const before = await pointers();

    const merged = must(
      await owner.client.schema("api").rpc("merge_people", {
        request_id: rid(),
        keep_person_id: kept.personId,
        merge_person_id: loser.personId,
      }),
    ) as { merge_id: string };

    expect(await pointers()).toEqual({
      receiver: kept.personId,
      subject: kept.personId,
      keys: before.keys,
    });
    const recorded = await db.query(
      `select e ->> 'id' as id, e ->> 'column' as col
         from public.person_merges m, jsonb_array_elements(m.moved) e
        where m.id = $1 and e ->> 'table' = 'notices'`,
      [merged.merge_id],
    );
    expect(recorded.rows.map((row) => `${row.id} ${row.col}`).sort()).toEqual(
      [
        `${asReceiver} person_id`,
        `${purged} person_id`,
        `${asSubject} about_person_id`,
      ].sort(),
    );

    const after = await copyNotice(asReceiver);
    await db.query("delete from public.notices where id = $1", [purged]);
    must(
      await owner.client
        .schema("api")
        .rpc("undo_merge", { request_id: rid(), merge_id: merged.merge_id }),
    );

    expect(await pointers()).toEqual(before);
    const keptOnes = (await noticesOf(db, clubId)).filter(
      (row) => row.person_id === kept.personId,
    );
    expect(keptOnes.map((row) => row.id)).toEqual([after]);
  });
});
