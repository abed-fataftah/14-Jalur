import { describe, expect, it } from "vitest";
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
