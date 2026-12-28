import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Spec 0002 AC-14: a missing or broken DEFAULT_CLUB_ID stops the app with a
// clear settings message. env.ts reads the settings when it loads, so each
// test sets them first and then loads a fresh copy of the module.

const VALID = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54421",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable",
  NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
  SUPABASE_SECRET_KEY: "secret",
  JOBS_SECRET: "a-jobs-secret-of-enough-length",
  DEFAULT_CLUB_ID: "00000000-0000-4000-8000-000000000014",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  SIGN_IN_CHANNEL: "sms",
} as const;

async function loadServerEnv(overrides: Record<string, string> = {}) {
  for (const [name, value] of Object.entries({ ...VALID, ...overrides })) {
    vi.stubEnv(name, value);
  }
  vi.resetModules();
  const { serverEnv } = await import("@/lib/env");
  return serverEnv;
}

describe("serverEnv", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns DEFAULT_CLUB_ID when it is a valid id", async () => {
    const serverEnv = await loadServerEnv();

    expect(serverEnv().DEFAULT_CLUB_ID).toBe(VALID.DEFAULT_CLUB_ID);
  });

  it("stops with a clear settings message when DEFAULT_CLUB_ID is empty", async () => {
    const serverEnv = await loadServerEnv({ DEFAULT_CLUB_ID: "" });

    expect(() => serverEnv()).toThrow(/App settings are missing or wrong/);
    expect(() => serverEnv()).toThrow(/DEFAULT_CLUB_ID/);
  });

  it("stops when DEFAULT_CLUB_ID is not a valid id", async () => {
    const serverEnv = await loadServerEnv({ DEFAULT_CLUB_ID: "club-14" });

    expect(() => serverEnv()).toThrow(/DEFAULT_CLUB_ID/);
  });

  it("stops when JOBS_SECRET is shorter than 16 characters", async () => {
    const serverEnv = await loadServerEnv({ JOBS_SECRET: "short" });

    expect(() => serverEnv()).toThrow(/JOBS_SECRET/);
  });

  it("does not name the secret's value in the message", async () => {
    const serverEnv = await loadServerEnv({
      DEFAULT_CLUB_ID: "",
      SUPABASE_SECRET_KEY: "sb_secret_do_not_print",
    });

    expect(() => serverEnv()).toThrow(
      expect.objectContaining({
        message: expect.not.stringContaining("sb_secret_do_not_print"),
      }),
    );
  });

  it("sends nothing for real unless told to (spec 0009, AC-18)", async () => {
    const serverEnv = await loadServerEnv();

    expect(serverEnv().NOTIFY_MODE).toBe("log");
  });

  it("stops in live mode when any Twilio setting is missing", async () => {
    const serverEnv = await loadServerEnv({ NOTIFY_MODE: "live" });

    for (const name of [
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_WHATSAPP_FROM",
    ]) {
      expect(() => serverEnv()).toThrow(new RegExp(name));
    }
  });

  it("stops in allowlist mode without a list", async () => {
    const serverEnv = await loadServerEnv({ NOTIFY_MODE: "allowlist" });

    expect(() => serverEnv()).toThrow(/NOTIFY_ALLOWLIST/);
  });
});
