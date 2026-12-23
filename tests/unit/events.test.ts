import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logScreenError } from "@/lib/screen-error";
import { trackEvent } from "@/lib/track";

// Spec 0003: AC-7. The support screens record one event line, and the error
// screens log one line that never carries the error message.

function lastLine(spy: { mock: { calls: unknown[][] } }): unknown {
  const call = spy.mock.calls.at(-1);
  return JSON.parse(String(call?.[0]));
}

describe("trackEvent", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T10:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["not_found_seen", "error_seen", "no_access_seen"] as const)(
    "writes one info line for %s",
    (name) => {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      trackEvent(name);
      expect(info).toHaveBeenCalledTimes(1);
      expect(lastLine(info)).toEqual({
        level: "info",
        event: name,
        time: "2026-12-23T10:00:00.000Z",
      });
    },
  );
});

describe("logScreenError", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs the digest of a server error", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const thrown = Object.assign(new Error("boom"), { digest: "123456" });
    logScreenError(thrown);
    expect(error).toHaveBeenCalledTimes(1);
    expect(lastLine(error)).toEqual({
      level: "error",
      event: "screen.error",
      digest: "123456",
    });
  });

  it("never logs the error message, which may hold data", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    logScreenError(
      Object.assign(new Error("phone +60123456789 not found"), {
        digest: "d1",
      }),
    );
    expect(String(error.mock.calls[0]?.[0])).not.toContain("+60123456789");
  });

  it.each([
    ["an error with no digest", new Error("no digest")],
    ["a digest that is not text", Object.assign(new Error("x"), { digest: 7 })],
    ["a thrown string", "just text"],
    ["undefined", undefined],
  ])("logs a null digest for %s", (_label, thrown) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    logScreenError(thrown);
    expect(lastLine(error)).toEqual({
      level: "error",
      event: "screen.error",
      digest: null,
    });
  });
});
