import twilio from "twilio";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  book,
  clubWithGame,
  clubWithOwner,
  databaseClient,
  newHelper,
  newPlayer,
} from "./activity";
import { newPerson } from "./accounts";
import { systemClient } from "./clients";
import { expectRefused, must, randomPhone, rid } from "./fixtures";
import {
  failNotice,
  jobsOf,
  onlyNotice,
  rolledBack,
  setQuietNow,
} from "./notices";

// Spec 0009, delivery and failure (AC-18 to AC-22, AC-26): the send job in
// log mode, the retry pace, Twilio's status reports and incoming messages
// through the real routes with real signatures, and the owner's Messages
// screen with Retry. NOTIFY_MODE is log here, so nothing reaches Twilio.

const TOKEN = "test-auth-token-0009";
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "";

vi.mock("server-only", () => ({}));
vi.stubEnv("TWILIO_AUTH_TOKEN", TOKEN);
vi.stubEnv("NOTIFY_MODE", "log");

const { runSendNotice } = await import("@/lib/notify/job");
const statusRoute = await import("@/app/api/twilio/status/route");
const inboundRoute = await import("@/app/api/twilio/inbound/route");

const api = systemClient().schema("api");
const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await db.end();
});

/** A club in quiet hours with one booking_received notice waiting. */
async function waitingNotice() {
  const club = await clubWithGame();
  await setQuietNow(db, club.clubId, true);
  const player = await newPlayer(club.clubId);
  await book(player.client, club.gameId, 3);
  const notice = await onlyNotice(db, club.clubId, "booking_received");
  return { ...club, player, notice };
}

const read = (clubId: string) => onlyNotice(db, clubId, "booking_received");

/** A webhook call signed as Twilio signs it, or with a given signature. */
function twilioPost(
  path: string,
  params: Record<string, string>,
  signature?: string,
): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature":
        signature ??
        twilio.getExpectedTwilioSignature(TOKEN, `${SITE}${path}`, params),
    },
    body: new URLSearchParams(params).toString(),
  });
}

async function report(
  noticeId: string,
  params: Record<string, string>,
  signature?: string,
): Promise<number> {
  const response = await statusRoute.POST(
    twilioPost(
      `/api/twilio/status?notice=${noticeId}`,
      { MessageSid: `SM${rid()}`, ...params },
      signature,
    ),
  );
  return response.status;
}

async function incoming(phone: string, signature?: string) {
  const response = await inboundRoute.POST(
    twilioPost(
      "/api/twilio/inbound",
      { From: `whatsapp:${phone}`, Body: "secret words from a player" },
      signature,
    ),
  );
  return { status: response.status, text: await response.text() };
}

describe("the send job in log mode (AC-18)", () => {
  it("marks the notice sent with a fake id and logs only the last 4 digits", async () => {
    const { clubId, player, notice } = await waitingNotice();
    const lines: string[] = [];
    const spies = (["log", "info"] as const).map((method) =>
      vi
        .spyOn(console, method)
        .mockImplementation((...parts) => void lines.push(parts.join(" "))),
    );
    const [job] = (
      await db.query("select * from public.jobs where record_id = $1", [
        notice.id,
      ])
    ).rows;

    await runSendNotice(job);
    spies.forEach((spy) => spy.mockRestore());

    const sent = await read(clubId);
    expect(sent.whatsapp_status).toBe("sent");
    expect(sent.whatsapp_sid).toMatch(/^log_/);
    const phone = player.phone ?? "";
    expect(lines.join("\n")).toContain(phone.slice(-4));
    expect(lines.join("\n")).not.toContain(phone.slice(1));
  });

  it("uses the pay template when money is owed, else the plain one", async () => {
    const { notice } = await waitingNotice();

    const templates = await rolledBack(db, async () => {
      const pay = await db.query(
        "select app.prepare_notice(app.system_actor(), $1) ->> 'template' as name",
        [notice.id],
      );
      await db.query(
        `update public.notices set "values" = "values" || '{"payable": false}' where id = $1`,
        [notice.id],
      );
      const plain = await db.query(
        "select app.prepare_notice(app.system_actor(), $1) ->> 'template' as name",
        [notice.id],
      );
      // Spec 0011: once free leaving has ended, the plain message goes.
      await db.query(
        `update public.bookings set free_until = now() - interval '1 minute'
          where id = (select booking_id from public.notices where id = $1)`,
        [notice.id],
      );
      const late = await db.query(
        "select app.prepare_notice(app.system_actor(), $1) ->> 'template' as name",
        [notice.id],
      );
      return [pay.rows[0]?.name, plain.rows[0]?.name, late.rows[0]?.name];
    });

    // While free leaving is ahead, the versions that say until when (spec 0011).
    expect(templates).toEqual([
      "booking_received_pay_until",
      "booking_received_until",
      "booking_received",
    ]);
  });

  it("falls back to the English template for a language with none", async () => {
    const { player, notice } = await waitingNotice();

    const locales = await rolledBack(db, async () => {
      const prepared = async () =>
        (
          await db.query(
            "select app.prepare_notice(app.system_actor(), $1) ->> 'locale' as locale",
            [notice.id],
          )
        ).rows[0]?.locale;
      await db.query("update public.people set locale = 'ms' where id = $1", [
        player.personId,
      ]);
      const fallback = await prepared();
      await db.query(
        "insert into public.notice_templates (kind, locale, content_sid) values ('booking_received_pay', 'ms', 'HX' || repeat('a', 32))",
      );
      return [fallback, await prepared()];
    });

    expect(locales).toEqual(["en", "ms"]);
  });

  it("fails at once when the template is missing", async () => {
    const { clubId, notice } = await waitingNotice();

    const result = await rolledBack(db, async () => {
      await db.query(
        "delete from public.notice_templates where kind in ('booking_received_pay', 'booking_received_pay_until')",
      );
      const prepared = await db.query(
        "select app.prepare_notice(app.system_actor(), $1) as data",
        [notice.id],
      );
      return { data: prepared.rows[0]?.data, notice: await read(clubId) };
    });

    expect(result.data).toBeNull();
    expect(result.notice).toMatchObject({
      whatsapp_status: "failed",
      failure_reason: "template_missing",
    });
  });
});

describe("retry pace and stuck notices (AC-19)", () => {
  it("waits 1, 5, 15 and 60 minutes between five tries", async () => {
    const { notice } = await waitingNotice();
    const [job] = await jobsOf(db, notice.id);

    const waits = await rolledBack(db, async () => {
      const seen: (string | number)[] = [];
      for (const tries of [1, 2, 3, 4, 5]) {
        await db.query(
          "update public.jobs set status = 'running', tries = $2 where id = $1",
          [job?.id, tries],
        );
        await db.query(
          "select app.finish_job(app.system_actor(), $1, false, 'send_failed')",
          [job?.id],
        );
        const row = (
          await db.query(
            "select status, round(extract(epoch from due_at - now()) / 60)::int as minutes from public.jobs where id = $1",
            [job?.id],
          )
        ).rows[0];
        seen.push(row.status === "due" ? row.minutes : row.status);
      }
      return seen;
    });

    expect(waits).toEqual([1, 5, 15, 60, "failed"]);
  });

  it("marks a notice whose job died as failed, and leaves the others alone", async () => {
    const { clubId, notice } = await waitingNotice();
    const statusAfter = (sql: string) =>
      rolledBack(db, async () => {
        await db.query(
          "update public.notices set send_after = now() - interval '61 minutes' where id = $1",
          [notice.id],
        );
        await db.query(sql, [notice.id]);
        await db.query("select app.notice_sweep(now())");
        const after = await read(clubId);
        return [after.whatsapp_status, after.failure_reason];
      });

    expect(
      await statusAfter(
        "update public.jobs set status = 'failed' where record_id = $1",
      ),
    ).toEqual(["failed", "unknown"]);
    expect(
      await statusAfter(
        "update public.jobs set status = 'due' where record_id = $1",
      ),
    ).toEqual(["waiting", null]);
    expect(
      await statusAfter(
        `with gone as (update public.jobs set status = 'failed' where record_id = $1 returning record_id)
         update public.notices set send_after = now() - interval '50 minutes'
          where id in (select record_id from gone)`,
      ),
    ).toEqual(["waiting", null]);
  });
});

describe("Twilio status reports (AC-20)", () => {
  it("only ever moves a notice forward", async () => {
    const { clubId, notice } = await waitingNotice();
    must(
      await api
        .rpc("system_notice_sent", { notice_id: notice.id, sid: `SM${rid()}` })
        .then((r) => ({ data: true, error: r.error })),
    );

    const seen: string[] = [];
    for (const status of [
      "sending",
      "delivered",
      "sent",
      "read",
      "failed",
      "delivered",
    ]) {
      expect(await report(notice.id, { MessageStatus: status })).toBe(200);
      seen.push((await read(clubId)).whatsapp_status);
    }

    expect(seen).toEqual([
      "sent",
      "delivered",
      "delivered",
      "read",
      "read",
      "read",
    ]);
  });

  it("keeps a report that arrives before the send result is saved", async () => {
    const { clubId, notice } = await waitingNotice();
    const sid = `SM${rid()}`;

    await report(notice.id, { MessageStatus: "delivered", MessageSid: sid });
    await api.rpc("system_notice_sent", { notice_id: notice.id, sid: "late" });

    expect(await read(clubId)).toMatchObject({
      whatsapp_status: "delivered",
      whatsapp_sid: sid,
    });
  });

  it.each([
    [{ ErrorCode: "63024" }, "not_on_whatsapp"],
    [{}, "unknown"],
  ] as const)("turns undelivered with %o into %s", async (extra, reason) => {
    const { clubId, notice } = await waitingNotice();

    await report(notice.id, {
      MessageStatus: "undelivered",
      MessageSid: `SM${rid()}`,
      ...extra,
    });

    expect(await read(clubId)).toMatchObject({
      whatsapp_status: "failed",
      failure_reason: reason,
    });
  });

  it("refuses a bad signature and changes nothing", async () => {
    const { clubId, notice } = await waitingNotice();

    expect(await report(notice.id, { MessageStatus: "delivered" }, "bad")).toBe(
      403,
    );

    expect(await read(clubId)).toMatchObject({
      whatsapp_status: "waiting",
      whatsapp_sid: null,
    });
  });

  it("answers 200 for a notice it does not know", async () => {
    expect(await report(rid(), { MessageStatus: "delivered" })).toBe(200);
    expect(await report("not-an-id", { MessageStatus: "delivered" })).toBe(200);
  });
});

describe("the automatic reply (AC-22)", () => {
  it("gives a stranger the general text once in 24 hours", async () => {
    const phone = randomPhone();

    const first = await incoming(phone);
    const second = await incoming(phone);

    expect(first.status).toBe(200);
    expect(first.text).toContain("Please contact your club");
    expect(first.text).not.toMatch(/\+\d{8,}/);
    expect(second.text).toContain("<Response/>");
  });

  it("replies again after 24 hours", async () => {
    const phone = randomPhone();
    await incoming(phone);
    await db.query(
      "update public.whatsapp_auto_replies set last_replied_at = now() - interval '25 hours' where phone = $1",
      [phone],
    );

    expect((await incoming(phone)).text).toContain("<Message>");
  });

  it("gives a member the owner's name and number", async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);

    const reply = await incoming(player.phone ?? "");

    expect(reply.text).toContain(owner.displayName);
    expect(reply.text).toContain(owner.phone);
  });

  it("gives one reply to two messages at the same moment", async () => {
    const phone = randomPhone();

    const replies = await Promise.all([incoming(phone), incoming(phone)]);

    expect(
      replies.filter((reply) => reply.text.includes("<Message>")),
    ).toHaveLength(1);
  });

  it("refuses a bad signature", async () => {
    const phone = randomPhone();
    expect((await incoming(phone, "bad")).status).toBe(403);
    const rows = await db.query(
      "select 1 from public.whatsapp_auto_replies where phone = $1",
      [phone],
    );
    expect(rows.rowCount).toBe(0);
  });

  it("keeps only the number and the time, never the message", async () => {
    const columns = await db.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'whatsapp_auto_replies' order by 1",
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "last_replied_at",
      "phone",
    ]);
  });
});

describe("the Messages screen and Retry (AC-21, AC-26)", () => {
  const list = (viewer: string, clubId: string, failedOnly = true) =>
    api.rpc("system_list_messages", {
      viewer_person_id: viewer,
      club_id: clubId,
      failed_only: failedOnly,
    });
  const count = async (viewer: string, clubId: string) =>
    (
      await api.rpc("system_failed_notice_count", {
        viewer_person_id: viewer,
        club_id: clubId,
      })
    ).data;

  it("lists failed notices by default with only the last 4 digits", async () => {
    const { clubId, owner, player, notice } = await waitingNotice();
    expect(must(await list(owner.personId, clubId))).toHaveLength(0);

    await failNotice(db, notice.id, "not_on_whatsapp");

    const rows = must(await list(owner.personId, clubId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      display_name: player.displayName,
      last4: player.phone?.slice(-4),
      failure_reason: "not_on_whatsapp",
    });
    expect(JSON.stringify(rows)).not.toContain(player.phone?.slice(1));
    expect(await count(owner.personId, clubId)).toBe(1);
  });

  it.each(["no_recipient", "not_needed", "replaced"])(
    "never lists a %s notice, even in All",
    async (status) => {
      const { clubId, owner, notice } = await waitingNotice();
      expect(must(await list(owner.personId, clubId, false))).toHaveLength(1);
      await db.query(
        "update public.notices set whatsapp_status = $2 where id = $1",
        [notice.id, status],
      );
      expect(must(await list(owner.personId, clubId, false))).toHaveLength(0);
    },
  );

  it("follows the players power, live", async () => {
    const { clubId, player, notice } = await waitingNotice();
    await failNotice(db, notice.id);
    const helper = await newHelper(db, clubId, ["players"]);
    const other = await newHelper(db, clubId, ["payments"]);

    expect(must(await list(helper.personId, clubId))).toHaveLength(1);
    expectRefused(await list(other.personId, clubId), "not_allowed");
    expectRefused(await list(player.personId, clubId), "not_allowed");
    expect(await count(other.personId, clubId)).toBe(0);

    await db.query(
      "update public.helper_powers set revoked_at = now() where member_id = $1",
      [helper.memberId],
    );
    expectRefused(await list(helper.personId, clubId), "not_allowed");
    expect(await count(helper.personId, clubId)).toBe(0);
  });

  it("sends a failed notice again once, however often it is tapped", async () => {
    const { clubId, owner, notice } = await waitingNotice();
    await failNotice(db, notice.id);
    const retry = (requestId: string) =>
      owner.client
        .schema("api")
        .rpc("retry_notice", { request_id: requestId, notice_id: notice.id });

    const taps = await Promise.all([retry(rid()), retry(rid())]);

    expect(taps.filter((tap) => tap.error === null)).toHaveLength(1);
    const refused = taps.find((tap) => tap.error !== null);
    expect(refused?.error?.message).toBe("notice_not_failed");
    const jobs = await jobsOf(db, notice.id);
    // The first job from the booking, and exactly one from Retry.
    expect(jobs).toHaveLength(2);
    expect((await read(clubId)).failure_reason).toBeNull();
    const recorded = await db.query(
      "select after from public.activity where club_id = $1 and action = 'notice_retried'",
      [clubId],
    );
    expect(recorded.rows.map((row) => row.after)).toEqual([
      { notice_id: notice.id, kind: "booking_received" },
    ]);
  });

  it("ignores a late report for the message that Retry replaced", async () => {
    const { clubId, owner, notice } = await waitingNotice();
    const [firstSid, secondSid] = [`SM${rid()}`, `SM${rid()}`];
    const failed = { MessageStatus: "failed", MessageSid: firstSid };
    await api.rpc("system_notice_sent", {
      notice_id: notice.id,
      sid: firstSid,
    });
    await report(notice.id, failed);
    must(
      await owner.client
        .schema("api")
        .rpc("retry_notice", { request_id: rid(), notice_id: notice.id }),
    );

    // Before the second send, then after it.
    await report(notice.id, failed);
    expect((await read(clubId)).whatsapp_status).toBe("waiting");
    await api.rpc("system_notice_sent", {
      notice_id: notice.id,
      sid: secondSid,
    });
    await report(notice.id, failed);
    expect(await read(clubId)).toMatchObject({
      whatsapp_status: "sent",
      whatsapp_sid: secondSid,
    });

    // The second message's own report still counts.
    await report(notice.id, {
      MessageStatus: "delivered",
      MessageSid: secondSid,
    });
    expect((await read(clubId)).whatsapp_status).toBe("delivered");
  });

  it("ignores both earlier messages after a second Retry (AC-20)", async () => {
    const { clubId, owner, notice } = await waitingNotice();
    const sids = [`SM${rid()}`, `SM${rid()}`, `SM${rid()}`] as const;
    const sent = async (sid: string) =>
      expect(
        (await api.rpc("system_notice_sent", { notice_id: notice.id, sid }))
          .error,
      ).toBeNull();
    const failed = (sid: string) =>
      report(notice.id, { MessageStatus: "failed", MessageSid: sid });
    for (const sid of [sids[0], sids[1]]) {
      await sent(sid);
      await failed(sid);
      must(
        await owner.client
          .schema("api")
          .rpc("retry_notice", { request_id: rid(), notice_id: notice.id }),
      );
    }
    await sent(sids[2]);

    await failed(sids[0]);
    await failed(sids[1]);

    expect(await read(clubId)).toMatchObject({
      whatsapp_status: "sent",
      whatsapp_sid: sids[2],
    });
  });

  it("pages through messages newest first with no repeats", async () => {
    const { clubId, owner, notice } = await waitingNotice();
    // Two share a time, so only the id tells them apart.
    await db.query(
      `insert into public.notices (club_id, person_id, kind, "values", dedupe_key, whatsapp_status, failure_reason, created_at)
       select club_id, person_id, kind, "values", gen_random_uuid()::text, 'failed', 'unknown', created_at - make_interval(mins => m)
         from public.notices, unnest(array[1, 2, 2, 3]) m where id = $1`,
      [notice.id],
    );
    const page = async (cursor?: { created_at: string; id: string }) =>
      must(
        await api.rpc("system_list_messages", {
          viewer_person_id: owner.personId,
          club_id: clubId,
          failed_only: true,
          after_created_at: cursor?.created_at,
          after_id: cursor?.id,
          max_rows: 2,
        }),
      );

    const first = await page();
    const second = await page(first[1]);
    const third = await page(second[1]);

    const rows = [...first, ...second];
    const times = rows.map((row) => Date.parse(row.created_at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
    expect(third).toEqual([]);
  });

  it("gives the same answer when the same request comes twice", async () => {
    const { owner, notice } = await waitingNotice();
    await failNotice(db, notice.id);
    const args = { request_id: rid(), notice_id: notice.id };

    const first = must(
      await owner.client.schema("api").rpc("retry_notice", args),
    );
    const again = must(
      await owner.client.schema("api").rpc("retry_notice", args),
    );

    expect(again).toEqual(first);
  });

  it("refuses a player, a helper without players, and another club's notice", async () => {
    const { clubId, player, notice } = await waitingNotice();
    await failNotice(db, notice.id);
    const helper = await newHelper(db, clubId, ["payments"]);
    const stranger = await clubWithOwner();
    const retry = (client: typeof player.client) =>
      client
        .schema("api")
        .rpc("retry_notice", { request_id: rid(), notice_id: notice.id });

    expectRefused(await retry(player.client), "not_allowed");
    expectRefused(await retry(helper.client), "not_allowed");
    expectRefused(await retry(stranger.owner.client), "notice_not_found");
  });
});
