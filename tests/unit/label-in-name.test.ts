import { describe, expect, it } from "vitest";
import messages from "../../messages/en.json" with { type: "json" };

// WCAG 2.5.3 (label in name): when a button shows short words and carries a
// longer aria-label, the aria-label must contain the shown words, so a voice
// control user can say what they see. In messages/en.json the shown words sit
// at `foo` and the aria-label at `fooLabel` beside it (or `button` and `label`
// in one group). This walks every such pair and checks the label holds the
// shown words.

type Tree = { readonly [key: string]: string | Tree };

type Pair = {
  readonly path: string;
  readonly shown: string;
  readonly label: string;
};

const pairsIn = (tree: Tree, prefix: string): readonly Pair[] =>
  Object.entries(tree).flatMap(([key, value]): readonly Pair[] => {
    if (typeof value !== "string") return pairsIn(value, `${prefix}${key}.`);
    const label = key === "button" ? tree.label : tree[`${key}Label`];
    return typeof label === "string"
      ? [{ path: `${prefix}${key}`, shown: value, label }]
      : [];
  });

// A placeholder stays as a mark, so shown words split by an inserted name
// ("Let {name} off" against "Let off") do not join up and pass.
const words = (text: string): string =>
  text
    .replace(/\{[^}]*\}/g, " {} ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

// Keys that end in Label but are not an aria-label for the key beside them.
const NOT_ARIA_LABELS: readonly string[] = [
  "payments.queue.readAmount", // readAmountLabel is a <dt> term, not a name
];

const pairs = pairsIn(messages as Tree, "").filter(
  (pair) => !NOT_ARIA_LABELS.includes(pair.path),
);

// A label that takes {shown} gets the shown words put in when it renders.
const holdsShown = ({ shown, label }: Pair): boolean =>
  label.includes("{shown}") || words(label).includes(words(shown));

describe("aria-labels hold the words the button shows", () => {
  it("finds the pairs to check", () => {
    expect(pairs.map((pair) => pair.path)).toContain(
      "ownerGame.list.clearNoShow",
    );
    expect(pairs.map((pair) => pair.path)).toContain("payments.letOff.button");
  });

  it.each(pairs)("$path", (pair) => {
    expect(holdsShown(pair), `"${pair.label}" lacks "${pair.shown}"`).toBe(
      true,
    );
  });
});
