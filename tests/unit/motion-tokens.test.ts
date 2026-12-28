import { describe, expect, it } from "vitest";
import {
  parseBezier,
  parseSeconds,
  tokenSeconds,
  tokenTween,
} from "@/lib/motion-tokens";

// Spec 0006, card motion: Motion takes its timings from the CSS tokens, so a
// token that does not parse must fall back to no motion, never throw.

describe("parseSeconds", () => {
  it("reads milliseconds and seconds", () => {
    expect(parseSeconds("240ms")).toBe(0.24);
    expect(parseSeconds("0.24s")).toBe(0.24);
    expect(parseSeconds(" 90ms ")).toBe(0.09);
  });

  it("reads 0, as reduced motion sets every duration", () => {
    expect(parseSeconds("0ms")).toBe(0);
    expect(parseSeconds("0s")).toBe(0);
  });

  it.each(["", "fast", "240", "-1ms", "1.5 s", "var(--x)"])(
    "gives 0 for %j",
    (value) => {
      expect(parseSeconds(value)).toBe(0);
    },
  );
});

describe("parseBezier", () => {
  it("reads a cubic-bezier into four numbers", () => {
    expect(parseBezier("cubic-bezier(0.2, 0, 0, 1)")).toEqual([0.2, 0, 0, 1]);
    expect(parseBezier(" cubic-bezier(.3,.0,.8,.15) ")).toEqual([
      0.3, 0, 0.8, 0.15,
    ]);
  });

  it.each([
    "",
    "ease-in-out",
    "cubic-bezier(0.2, 0, 1)",
    "cubic-bezier(a, b, c, d)",
    "cubic-bezier(0.2, 0, 0, 1, 1)",
  ])("falls back to linear for %j", (value) => {
    expect(parseBezier(value)).toEqual([0, 0, 1, 1]);
  });
});

describe("token readers on the server", () => {
  it("give no motion when there is no page to read", () => {
    expect(tokenSeconds("--dur-mod-1")).toBe(0);
    expect(tokenTween("--dur-mod-1", "--ease-standard")).toEqual({
      duration: 0,
      ease: [0, 0, 1, 1],
    });
  });
});
