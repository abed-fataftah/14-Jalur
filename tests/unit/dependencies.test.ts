import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Spec 0003, AC-18: no other motion library and no drag library. Feature 7
// (pitch booking, spec 0006) added motion, which runs the drag and the card
// motion with a small pure drop rule, so no drag library is needed.
const NOT_YET = [
  "framer-motion",
  "@dnd-kit/core",
  "@dnd-kit/sortable",
  "react-dnd",
  "react-beautiful-dnd",
  "@hello-pangea/dnd",
  "next-themes",
];

describe("dependencies", () => {
  it("has no second motion library, no drag library and no theme switcher", () => {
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
