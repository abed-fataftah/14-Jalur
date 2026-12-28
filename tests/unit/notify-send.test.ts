import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/lib/database.types";

// Spec 0009, the sender and the send_notice job (AC-18, AC-19). Twilio and
// the database are the boundaries, so both are mocked and no test can ever
// send a real message. The same job runs against the real database, in log
// mode, in tests/db/notices-delivery.test.ts.

const create = vi.fn();
const rpc = vi.fn();
const env = vi.fn();
const logged: unknown[] = [];
const log = (...args: unknown[]) => void logged.push(args);

vi.mock("server-only", () => ({}));
vi.mock("twilio", () => ({ default: () => ({ messages: { create } }) }));
vi.mock("@/lib/env", () => ({
  serverEnv: env,
  publicEnv: { NEXT_PUBLIC_SITE_URL: "https://club.test" },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({ schema: () => ({ rpc }) }),
}));
vi.mock("@/lib/logger", async (original) => ({
  ...(await original<typeof import("@/lib/logger")>()),
  logger: { info: log, warn: log, error: log },
}));

const { sendWhatsApp, sendsFor } = await import("@/lib/notify");
const { runSendNotice } = await import("@/lib/notify/job");

const NOTICE = "00000000-0000-4000-8000-0000000000c1";
const GAME = "00000000-0000-4000-8000-0000000000a1";
const PHONE = "+60123456702";
const HX = `HX${"0".repeat(32)}`;
const LIVE = {
  NOTIFY_MODE: "live",
  TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "token",
  TWILIO_WHATSAPP_FROM: "+15550001111",
};
const PREPARED = {
  notice_id: NOTICE,
  kind: "game_cancelled",
  template: "game_cancelled",
  locale: "en",
  phone: PHONE,
  values: { starts_at: "2026-12-30T13:00:00Z", field_name: "Seed Field" },
  content_sid: HX,
  club_time_zone: "Asia/Kuala_Lumpur",
  currency: "MYR",
  game_id: GAME,
  booking_id: null,
  proof_id: null,
};
const MESSAGE = {
  noticeId: NOTICE,
  to: PHONE,
  contentSid: HX,
  variables: { "1": "secret words" },
  statusCallback: `https://club.test/api/twilio/status?notice=${NOTICE}`,
};

function job(tries: number) {
  return {
    record_id: NOTICE,
    tries,
  } as Database["public"]["Tables"]["jobs"]["Row"];
}

const called = () => rpc.mock.calls.map(([name]) => name as string);

beforeEach(() => {
  vi.clearAllMocks();
  logged.length = 0;
  env.mockReturnValue(LIVE);
  create.mockResolvedValue({ sid: "SM1" });
  rpc.mockImplementation(async (name: string) => ({
    data: name === "system_prepare_notice" ? PREPARED : null,
    error: null,
  }));
});

describe("sendsFor", () => {
  it("sends to nobody in log mode and to everybody in live mode", () => {
    expect(sendsFor("log", PHONE, PHONE)).toBe(false);
    expect(sendsFor("live", undefined, PHONE)).toBe(true);
  });

  it("sends only to whole numbers on the list in allowlist mode", () => {
    expect(sendsFor("allowlist", `+601, ${PHONE}`, PHONE)).toBe(true);
    expect(sendsFor("allowlist", `${PHONE}9`, PHONE)).toBe(false);
    expect(sendsFor("allowlist", undefined, PHONE)).toBe(false);
  });
});

describe("sendWhatsApp (AC-18)", () => {
  it.each([
    { NOTIFY_MODE: "log" },
    { ...LIVE, NOTIFY_MODE: "allowlist", NOTIFY_ALLOWLIST: "+60111111111" },
  ])("never reaches Twilio in $NOTIFY_MODE mode", async (settings) => {
    env.mockReturnValue(settings);

    const result = await sendWhatsApp(MESSAGE);

    expect(result).toMatchObject({
      ok: true,
      faked: true,
      sid: expect.stringMatching(/^log_/),
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("sends the approved template with its variables and report address", async () => {
    expect(await sendWhatsApp(MESSAGE)).toEqual({
      ok: true,
      sid: "SM1",
      faked: false,
    });
    expect(create).toHaveBeenCalledWith({
      from: "whatsapp:+15550001111",
      to: `whatsapp:${PHONE}`,
      contentSid: HX,
      contentVariables: '{"1":"secret words"}',
      statusCallback: MESSAGE.statusCallback,
    });
  });

  it("never logs the full number or the message", async () => {
    create.mockRejectedValue({ code: 21211 });
    await sendWhatsApp(MESSAGE);
    env.mockReturnValue({ NOTIFY_MODE: "log" });
    await sendWhatsApp(MESSAGE);

    const text = JSON.stringify(logged);
    expect(logged.length).toBeGreaterThan(1);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain("secret words");
  });
});

describe("runSendNotice (AC-18, AC-19)", () => {
  it("records Twilio's id after a send", async () => {
    await runSendNotice(job(1));

    expect(rpc).toHaveBeenLastCalledWith("system_notice_sent", {
      notice_id: NOTICE,
      sid: "SM1",
    });
  });

  it("sends nothing when the notice is no longer waiting", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await runSendNotice(job(1));
    expect(create).not.toHaveBeenCalled();
    expect(called()).toEqual(["system_prepare_notice"]);
  });

  it("throws on a temporary failure, so the queue tries again", async () => {
    create.mockRejectedValue({ code: 20503 });
    await expect(runSendNotice(job(4))).rejects.toThrow(
      "send_failed: twilio_unavailable",
    );
    expect(called()).not.toContain("system_notice_failed");
  });

  it.each([
    ["the fifth try", 5, 20503, "twilio_unavailable"],
    ["a permanent failure", 1, 63024, "not_on_whatsapp"],
  ])("marks the notice failed on %s", async (_, tries, code, reason) => {
    create.mockRejectedValue({ code });
    await runSendNotice(job(tries));
    expect(rpc).toHaveBeenLastCalledWith("system_notice_failed", {
      notice_id: NOTICE,
      reason,
    });
  });

  it("marks the notice failed when its values cannot be read", async () => {
    rpc.mockImplementation(async (name: string) => ({
      data:
        name === "system_prepare_notice" ? { ...PREPARED, values: {} } : null,
      error: null,
    }));
    await runSendNotice(job(1));
    expect(create).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenLastCalledWith("system_notice_failed", {
      notice_id: NOTICE,
      reason: "unknown",
    });
  });

  it.each(["system_prepare_notice", "system_notice_sent"])(
    "throws when %s fails, so nothing is lost",
    async (broken) => {
      rpc.mockImplementation(async (name: string) =>
        name === broken
          ? { data: null, error: { code: "57014" } }
          : { data: PREPARED, error: null },
      );
      await expect(runSendNotice(job(1))).rejects.toThrow("57014");
    },
  );
});
