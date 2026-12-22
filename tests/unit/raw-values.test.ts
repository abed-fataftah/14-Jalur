import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Spec 0003, AC-4: components use token names. Outside src/app/tokens.css no
// file in src/components or src/app holds a raw hex colour or a raw
// millisecond value.

const ROOTS = ["src/components", "src/app"];
const ALLOWED = new Set([join("src", "app", "tokens.css")]);
const SOURCE = /\.(tsx?|css)$/;

function filesUnder(dir: string): readonly string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return filesUnder(path);
    }
    return SOURCE.test(entry.name) ? [path] : [];
  });
}

function findings(pattern: RegExp): readonly string[] {
  return ROOTS.flatMap(filesUnder)
    .filter((file) => !ALLOWED.has(file))
    .flatMap((file) =>
      readFileSync(file, "utf8")
        .split(/\r?\n/)
        .flatMap((line, index) =>
          pattern.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : [],
        ),
    );
}

describe("no raw design values", () => {
  it("has no raw hex colour", () => {
    expect(findings(/#[0-9a-fA-F]{3,8}\b/)).toEqual([]);
  });

  it("has no raw millisecond value", () => {
    expect(findings(/\b\d+(\.\d+)?ms\b/)).toEqual([]);
  });
});
