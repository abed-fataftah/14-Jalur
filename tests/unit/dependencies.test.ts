import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Spec 0003, AC-18: this feature adds no motion library and no drag library.
// Both arrive with feature 7 (pitch booking), which updates this list.
const NOT_YET = [
  "motion",
  "framer-motion",
  "@dnd-kit/core",
  "@dnd-kit/sortable",
  "react-dnd",
  "react-beautiful-dnd",
  "@hello-pangea/dnd",
  "next-themes",
];

describe("dependencies", () => {
  it("has no motion, drag or theme switcher library yet", () => {
    const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const installed = Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    });
    expect(installed.filter((name) => NOT_YET.includes(name))).toEqual([]);
  });
});
