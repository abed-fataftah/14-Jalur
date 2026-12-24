import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Spec 0003, AC-1: src/app/tokens.css carries every custom property of the
// approved package with the same value. Only the two font tokens may differ.
const PACKAGE_FILE = "design-handoff/tokens.css";
const APP_FILE = "src/app/tokens.css";
const ALLOWED_DIFFERENCES: ReadonlySet<string> = new Set([
  "--j-font-display",
  "--j-font-body",
]);

/** Collapses formatting so a reformatted value still compares equal. */
function normaliseValue(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s*,\s*/g, ", ")
    .trim();
}

/**
 * The custom properties of every top level `:root` rule, merged in file order.
 * Anything nested in an at rule (@media, @theme) is skipped.
 */
function rootCustomProperties(css: string): ReadonlyMap<string, string> {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: string[] = [];
  const preludes: string[] = [];
  let depth = 0;
  let prelude = "";
  let body = "";

  for (const char of source) {
    if (char === "{") {
      preludes.push(prelude.trim());
      depth += 1;
      prelude = "";
      body = "";
    } else if (char === "}") {
      const opened = preludes.pop() ?? "";
      depth -= 1;
      if (depth === 0 && opened === ":root") {
        blocks.push(body);
      }
      prelude = "";
      body = "";
    } else if (char === ";" && depth === 0) {
      // A statement at the top, such as @import. Not part of any rule.
      prelude = "";
    } else {
      prelude += char;
      body += char;
    }
  }

  const entries = blocks
    .flatMap((block) => block.split(";"))
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration.startsWith("--"))
    .map((declaration): [string, string] => {
      const colon = declaration.indexOf(":");
      return [
        declaration.slice(0, colon).trim(),
        normaliseValue(declaration.slice(colon + 1)),
      ];
    });
  return new Map(entries);
}

describe("design tokens", () => {
  const packageTokens = rootCustomProperties(
    readFileSync(PACKAGE_FILE, "utf8"),
  );
  const appTokens = rootCustomProperties(readFileSync(APP_FILE, "utf8"));

  it("reads the package file (sanity check on the parser)", () => {
    expect(packageTokens.get("--j-night")).toBe("#0A0C10");
    expect(packageTokens.get("--j-space-5")).toBe("20px");
    expect(packageTokens.get("--primary")).toBe("var(--j-action)");
    // Values inside @media are not top level and must not leak in.
    expect(packageTokens.get("--dur-fast-1")).toBe("70ms");
  });

  it("has every package token in the app with the same value", () => {
    const differences = [...packageTokens]
      .filter(([name]) => !ALLOWED_DIFFERENCES.has(name))
      .filter(([name, value]) => appTokens.get(name) !== value)
      .map(
        ([name, value]) =>
          `${name}: package ${value}, app ${appTokens.get(name)}`,
      );
    expect(differences).toEqual([]);
  });

  it("adds no token the package does not have", () => {
    const extra = [...appTokens.keys()].filter(
      (name) => !packageTokens.has(name),
    );
    expect(extra).toEqual([]);
  });

  it("points the two font tokens at the next/font faces first", () => {
    expect(appTokens.get("--j-font-display")).toMatch(
      /^var\(--font-display-face\), "Arial Narrow"/,
    );
    expect(appTokens.get("--j-font-body")).toMatch(
      /^var\(--font-body-face\), /,
    );
  });
});

describe("rootCustomProperties", () => {
  it("handles several declarations on one line and merges two :root blocks", () => {
    const css = `:root { --a: 1px; --b: 2px; }
      @media (x) { :root { --a: 9px; } }
      /* :root { --c: 3px; } */
      :root { --c: rgba(1, 2, 3, 0.5); }`;
    expect([...rootCustomProperties(css)]).toEqual([
      ["--a", "1px"],
      ["--b", "2px"],
      ["--c", "rgba(1, 2, 3, 0.5)"],
    ]);
  });
});
