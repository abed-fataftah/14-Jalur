import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "next-intl";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json" with { type: "json" };

vi.mock("server-only", () => ({}));

const { bellCount } = await import("@/features/notices/components/notice-bell");

// Spec 0009, AC-27: every word on the notice screens comes from
// messages/en.json. The lint rule for this covers src/components and src/app
// only, and the notice components live in src/features.

const DIR = join("src", "features", "notices", "components");
const WORD_ATTRIBUTES = new Set(["aria-label", "alt", "title", "placeholder"]);

/** The words written straight into a component's markup. */
function wordsIn(name: string, source: string): readonly string[] {
  const file = ts.createSourceFile(
    name,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const visit = (node: ts.Node): readonly string[] => {
    const inside = node.getChildren(file).flatMap(visit);
    if (ts.isJsxText(node) && /\p{L}/u.test(node.text)) {
      return [`${name}: ${node.text.trim()}`, ...inside];
    }
    const literal =
      ts.isStringLiteralLike(node) && /\p{L}/u.test(node.text)
        ? node
        : undefined;
    if (literal === undefined) {
      return inside;
    }
    const holder = ts.isJsxExpression(literal.parent)
      ? literal.parent.parent
      : literal.parent;
    const shown =
      ts.isJsxElement(holder) ||
      ts.isJsxFragment(holder) ||
      (ts.isJsxAttribute(holder) &&
        WORD_ATTRIBUTES.has(holder.name.getText(file)));
    return shown ? [`${name}: ${literal.text}`, ...inside] : inside;
  };
  return visit(file);
}

describe("the words on the notice screens (AC-27)", () => {
  it("are never written inside a component", () => {
    const files = readdirSync(DIR).filter((name) => name.endsWith(".tsx"));
    expect(files.length).toBeGreaterThan(0);

    const found = files.flatMap((name) =>
      wordsIn(name, readFileSync(join(DIR, name), "utf8")),
    );

    expect(found).toEqual([]);
  });

  it("would be caught in text, in braces and in a label", () => {
    const sample = `const a = <p className="x">Hello<b aria-label="Close">{"There"}</b>{t("key")}</p>;`;
    expect(wordsIn("sample", sample)).toEqual([
      "sample: Hello",
      "sample: Close",
      "sample: There",
    ]);
  });
});

describe("the number drawn on the bell (AC-16)", () => {
  it.each([
    [0, undefined],
    [1, "1"],
    [99, "99"],
    [100, "99+"],
  ])("for %i unread is %s", (unread, shown) => {
    expect(bellCount(unread)).toBe(shown);
  });
});

describe("the bell's screen reader name (AC-27)", () => {
  const t = createTranslator({ locale: "en", messages, namespace: "notices" });
  const nameFor = (unread: number) =>
    t("bell", { count: unread, shown: bellCount(unread) ?? "" });

  it.each([
    [0, "Notices"],
    [1, "Notices, 1 unread"],
    [99, "Notices, 99 unread"],
    [100, "Notices, 99+ unread"],
    [150, "Notices, 99+ unread"],
  ])("for %i unread is %s, holding the number drawn", (unread, name) => {
    expect(nameFor(unread)).toBe(name);
    expect(name).toContain(bellCount(unread) ?? "Notices");
  });
});
