import twilio from "twilio";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Spec 0009, the Twilio webhooks' own work (AC-20, AC-22): what counts as
// really from Twilio, and what happens when the database can't answer. The
// signatures are real; settings and the database are mocked. The same routes
// run against the real database in tests/db/notices-delivery.test.ts.

const rpc = vi.fn();
const env = vi.fn();
const logged: unknown[] = [];
const log = (...args: unknown[]) => void logged.push(args);

vi.mock("server-only", () => ({}));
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

const statusRoute = await import("@/app/api/twilio/status/route");
const inboundRoute = await import("@/app/api/twilio/inbound/route");

const TOKEN = "test-auth-token-0009";
const NOTICE = "00000000-0000-4000-8000-0000000000c1";
const OTHER_NOTICE = "00000000-0000-4000-8000-0000000000c2";
const STATUS_PATH = `/api/twilio/status?notice=${NOTICE}`;
const DELIVERED = { MessageSid: "SM1", MessageStatus: "delivered" };
const PHONE = "+60123456702";
const INCOMING = { From: `whatsapp:${PHONE}`, Body: "secret words" };

const sign = (
  path: string,
  params: Record<string, string>,
  site = "https://club.test",
) => twilio.getExpectedTwilioSignature(TOKEN, `${site}${path}`, params);

function post(
  path: string,
  params: Record<string, string>,
  signature: string | undefined,
  host = "https://club.test",
): Request {
  return new Request(`${host}${path}`, {
    method: "POST",
    headers: signature === undefined ? {} : { "x-twilio-signature": signature },
    body: new URLSearchParams(params),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  logged.length = 0;
  env.mockReturnValue({ TWILIO_AUTH_TOKEN: TOKEN });
  rpc.mockResolvedValue({ data: null, error: null });
});

describe("the status report check (AC-20)", () => {
  it("checks the address Twilio was given, not the host that was called", async () => {
    // Behind a proxy the request's own host differs from the public one.
    const signature = sign(STATUS_PATH, DELIVERED);

    const response = await statusRoute.POST(
      post(STATUS_PATH, DELIVERED, signature, "http://10.0.0.5:3000"),
    );

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "system_notice_status",
      expect.objectContaining({ notice_id: NOTICE, status: "delivered" }),
    );
  });

  it.each([
    ["no signature", STATUS_PATH, DELIVERED, undefined],
    [
      "a changed status",
      STATUS_PATH,
      { ...DELIVERED, MessageStatus: "failed" },
      sign(STATUS_PATH, DELIVERED),
    ],
    [
      "another notice's id in the address",
      `/api/twilio/status?notice=${OTHER_NOTICE}`,
      DELIVERED,
      sign(STATUS_PATH, DELIVERED),
    ],
    [
      "a signature made for another site",
      STATUS_PATH,
      DELIVERED,
      sign(STATUS_PATH, DELIVERED, "https://other.test"),
    ],
  ])("refuses %s", async (_, path, params, signature) => {
    const response = await statusRoute.POST(post(path, params, signature));

    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([undefined, ""])(
    "refuses everything when the auth token is %o",
    async (token) => {
      env.mockReturnValue({ TWILIO_AUTH_TOKEN: token });

      const response = await statusRoute.POST(
        post(STATUS_PATH, DELIVERED, sign(STATUS_PATH, DELIVERED)),
      );

      expect(response.status).toBe(403);
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("refuses a body that is not a form", async () => {
    const response = await statusRoute.POST(
      new Request(`https://club.test${STATUS_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-twilio-signature": sign(STATUS_PATH, {}),
        },
        body: "{}",
      }),
    );

    expect(response.status).toBe(403);
  });

  it("answers 500 when the save fails, so Twilio reports again", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "57P01" } });

    const response = await statusRoute.POST(
      post(STATUS_PATH, DELIVERED, sign(STATUS_PATH, DELIVERED)),
    );

    expect(response.status).toBe(500);
  });
});

describe("the automatic reply when something is wrong (AC-22)", () => {
  const call = () =>
    inboundRoute.POST(
      post(
        "/api/twilio/inbound",
        INCOMING,
        sign("/api/twilio/inbound", INCOMING),
      ),
    );

  it.each([
    ["the database fails", { data: null, error: { code: "57P01" } }],
    ["the answer cannot be read", { data: { odd: true }, error: null }],
  ])("stays silent when %s", async (_, result) => {
    rpc.mockResolvedValue(result);

    const response = await call();

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<Response/>");
    // Neither the number nor the words reach the log.
    expect(JSON.stringify(logged)).not.toContain(PHONE.slice(1));
    expect(JSON.stringify(logged)).not.toContain(INCOMING.Body);
  });

  it("hands the database the number only, never the message", async () => {
    await call();

    expect(rpc.mock.calls).toEqual([["system_auto_reply", { phone: PHONE }]]);
  });
});

describe("a tap on a waitlist button (spec 0010, AC-12 to AC-15)", () => {
  const ENTRY = "00000000-0000-4000-8000-0000000000e1";
  const TAP = {
    ...INCOMING,
    MessageSid: "SM10",
    ButtonPayload: `waitlist:yes:${ENTRY}`,
  };
  const tap = (params: Record<string, string> = TAP, signature?: string) =>
    inboundRoute.POST(
      post(
        "/api/twilio/inbound",
        params,
        signature ?? sign("/api/twilio/inbound", params),
      ),
    );

  it("hands over the number, answer and place, with one request id per message", async () => {
    await tap();
    await tap();
    await tap({ ...TAP, MessageSid: "SM11" });

    const sent = rpc.mock.calls.map(([, args]) => args);
    expect(rpc.mock.calls[0]).toEqual([
      "system_answer_waitlist",
      {
        request_id: expect.any(String),
        phone: PHONE,
        answer: "yes",
        entry_id: ENTRY,
      },
    ]);
    expect(sent[1].request_id).toBe(sent[0].request_id);
    expect(sent[2].request_id).not.toBe(sent[0].request_id);
  });

  it("refuses a button code changed after signing", async () => {
    const signature = sign("/api/twilio/inbound", TAP);

    const response = await tap(
      { ...TAP, ButtonPayload: `waitlist:no:${ENTRY}` },
      signature,
    );

    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["the database fails", { data: null, error: { code: "57P01" } }],
    ["the answer cannot be read", { data: { odd: true }, error: null }],
  ])("still answers, pointing to the app, when %s", async (_, result) => {
    rpc.mockResolvedValue(result);

    const response = await tap();

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("please use the app");
    expect(JSON.stringify(logged)).not.toContain(PHONE.slice(1));
    expect(JSON.stringify(logged)).not.toContain(INCOMING.Body);
  });

  it("treats an unknown button as any other message", async () => {
    await tap({ ...TAP, ButtonPayload: "something:else" });

    expect(rpc.mock.calls).toEqual([["system_auto_reply", { phone: PHONE }]]);
  });
});
