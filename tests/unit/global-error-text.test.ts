import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import text from "../../src/app/global-error-text.json" with { type: "json" };
import messages from "../../messages/en.json" with { type: "json" };

// Next.js loads the last resort error screen with every page, so it keeps a
// small copy of its words instead of importing the whole message file
// (spec 0003, AC-18: the script budget of "/").
describe("the last resort error screen's text", () => {
  it("equals the support messages", () => {
    const { mark, seeAllGames, error } = messages.support;
    expect(text).toEqual({ mark, seeAllGames, ...error });
  });

  it("never pulls the whole message file into the first load", () => {
    const source = readFileSync("src/app/global-error.tsx", "utf8");
    expect(source).not.toContain("messages/en.json");
  });
});
