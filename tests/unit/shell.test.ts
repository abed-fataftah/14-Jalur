import { NextIntlClientProvider } from "next-intl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import messages from "../../messages/en.json" with { type: "json" };
import { NavCount } from "@/components/shell/nav-count";
import {
  OWNER_LINKS,
  PLAYER_LINKS,
  isCurrentPath,
  linksFor,
} from "@/components/shell/nav-links";
import { toViewer } from "@/lib/auth/viewer";

// Spec 0003: AC-5 and AC-6 (which links the shells show and which one is
// current), and the shell viewer from the verify value sourcing table.

const PERSON = {
  kind: "person",
  authUserId: "secret-user-id",
  personId: "secret-person-id",
  memberId: "secret-member-id",
  clubId: "club-1",
  displayName: "Ali",
  favouritePosition: "keeper",
  phone: "+60123456701",
  locale: "en",
  role: "player",
  status: "active",
  powers: [],
} as const;

describe("toViewer", () => {
  it("turns a visitor into a visitor viewer", () => {
    expect(toViewer({ kind: "visitor" })).toEqual({ kind: "visitor" });
  });

  it("turns an unfinished sign in into an unfinished viewer (spec 0004, AC-5)", () => {
    expect(
      toViewer({ kind: "unfinished", authUserId: "u1", phone: "+60123456701" }),
    ).toEqual({ kind: "unfinished" });
  });

  it("turns a player into a viewer with their name who cannot admin", () => {
    expect(toViewer(PERSON)).toEqual({
      kind: "player",
      displayName: "Ali",
      canAdmin: false,
    });
  });

  it("lets the owner and an active helper with a power admin (spec 0004, AC-14)", () => {
    expect(toViewer({ ...PERSON, role: "owner" })).toMatchObject({
      canAdmin: true,
    });
    expect(
      toViewer({ ...PERSON, role: "helper", powers: ["games"] }),
    ).toMatchObject({ canAdmin: true });
    expect(toViewer({ ...PERSON, role: "helper", powers: [] })).toMatchObject({
      canAdmin: false,
    });
    expect(
      toViewer({
        ...PERSON,
        role: "helper",
        status: "blocked",
        powers: ["games"],
      }),
    ).toMatchObject({ canAdmin: false });
  });

  it("never passes ids or the phone on to the shell", () => {
    const shown = JSON.stringify(toViewer(PERSON));
    expect(shown).not.toContain("secret");
    expect(shown).not.toContain("+60123456701");
  });
});

describe("linksFor", () => {
  it("gives the player links Games then Me", () => {
    expect(linksFor("player")).toBe(PLAYER_LINKS);
    expect(PLAYER_LINKS.map((link) => [link.href, link.labelKey])).toEqual([
      ["/", "nav.games"],
      ["/me", "nav.me"],
    ]);
  });

  it("gives the owner links Games, New game, Payments, Activity then Messages", () => {
    expect(linksFor("owner")).toBe(OWNER_LINKS);
    expect(OWNER_LINKS.map((link) => [link.href, link.labelKey])).toEqual([
      ["/admin", "nav.games"],
      ["/admin/games/new", "owner.newGame"],
      ["/admin/payments", "owner.payments"],
      ["/admin/activity", "owner.activity"],
      ["/admin/messages", "owner.messages"],
    ]);
  });
});

describe("isCurrentPath", () => {
  it("is current on an exact match", () => {
    expect(isCurrentPath("/me", "/me")).toBe(true);
    expect(isCurrentPath("/admin", "/admin")).toBe(true);
  });

  it("does not mark a parent link on a child path", () => {
    expect(isCurrentPath("/admin/games/new", "/admin")).toBe(false);
    expect(isCurrentPath("/me", "/")).toBe(false);
  });

  it("does not treat a trailing slash or a longer name as a match", () => {
    expect(isCurrentPath("/me/", "/me")).toBe(false);
    expect(isCurrentPath("/meet", "/me")).toBe(false);
  });

  it.each([
    ["/", "player"],
    ["/me", "player"],
    ["/admin", "owner"],
    ["/admin/games/new", "owner"],
  ] as const)("marks exactly one link on %s", (pathname, set) => {
    const current = linksFor(set).filter((link) =>
      isCurrentPath(pathname, link.href),
    );
    expect(current).toHaveLength(1);
  });

  it("marks no link on a page outside the set", () => {
    const current = linksFor("player").filter((link) =>
      isCurrentPath("/sign-in", link.href),
    );
    expect(current).toEqual([]);
  });
});

// Spec 0009, AC-21 and AC-27: the failed count on the owner's Messages link.
// The number is drawn for the eye and hidden from screen readers; the words
// beside it are what a screen reader hears. Past 99 both say "99+", so the
// link's name holds the text a speech user sees (WCAG 2.5.3).
describe("NavCount", () => {
  const MESSAGES_LINK = OWNER_LINKS.find(
    (link) => link.href === "/admin/messages",
  )!;
  const GAMES_LINK = OWNER_LINKS.find((link) => link.href === "/admin")!;

  /** The count as rendered: the drawn number and the words read aloud. */
  const render = (
    link: typeof MESSAGES_LINK,
    counts: Readonly<Record<string, number>> | undefined,
  ) => {
    const html = renderToStaticMarkup(
      // No JSX in a .test.ts file, and the provider's props type needs children.
      // eslint-disable-next-line react/no-children-prop
      createElement(NextIntlClientProvider, {
        locale: "en",
        messages,
        children: createElement(NavCount, { link, counts }),
      }),
    );
    return {
      html,
      drawn: /<span aria-hidden="true"[^>]*>([^<]*)<\/span>/.exec(html)?.[1],
      heard: /<span class="sr-only">([^<]*)<\/span>/.exec(html)?.[1],
    };
  };

  it.each([
    [1, "1"],
    [2, "2"],
    [99, "99"],
  ])("draws %i failed as %s and reads the same number", (failed, shown) => {
    const { drawn, heard } = render(MESSAGES_LINK, {
      "/admin/messages": failed,
    });
    expect(drawn).toBe(shown);
    expect(heard).toBe(`, ${shown} failed`);
  });

  it.each([100, 150, 10_000])(
    "draws %i failed as 99+ and reads 99+ too, never the raw number",
    (failed) => {
      const { drawn, heard } = render(MESSAGES_LINK, {
        "/admin/messages": failed,
      });
      expect(drawn).toBe("99+");
      expect(heard).toBe(", 99+ failed");
      expect(heard).not.toContain(String(failed));
    },
  );

  it("keeps the drawn number inside the words read aloud at every size", () => {
    for (const failed of [1, 9, 10, 99, 100, 101, 999]) {
      const { drawn, heard } = render(MESSAGES_LINK, {
        "/admin/messages": failed,
      });
      expect(heard).toContain(drawn);
    }
  });

  it("hides the drawn number from screen readers", () => {
    const { html } = render(MESSAGES_LINK, { "/admin/messages": 150 });
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>99\+<\/span>/);
  });

  it.each([
    ["no counts at all", undefined],
    ["no count for this link", {}],
    ["a count of 0", { "/admin/messages": 0 }],
    ["a count below 0", { "/admin/messages": -3 }],
  ])("draws nothing for %s", (_, counts) => {
    expect(render(MESSAGES_LINK, counts).html).toBe("");
  });

  it("draws nothing on a link that can not carry a count", () => {
    expect(render(GAMES_LINK, { "/admin": 150 }).html).toBe("");
  });
});
