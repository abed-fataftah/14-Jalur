import { describe, expect, it, vi } from "vitest";

// "server-only" throws outside a React Server Component build. caller.ts is
// imported here only for its pure helpers, so the guard is stubbed.
vi.mock("server-only", () => ({}));

import { adminGate, holdsPower, isOwner } from "@/lib/auth/admin-gate";
import { e164FromAuth, pickMember, type PersonCaller } from "@/lib/auth/caller";
import { POWERS } from "@/lib/auth/roles";
import {
  HOME_PATH,
  safeNext,
  signInPath,
  withSpot,
  withWait,
} from "@/lib/auth/safe-next";

// Spec 0004: AC-14 (who opens the admin pages), the `next` and `spot` rows of
// the verify value sourcing table (open redirects), and the caller helpers.

const PERSON: PersonCaller = {
  kind: "person",
  authUserId: "auth-1",
  personId: "person-1",
  memberId: "member-1",
  clubId: "club-1",
  displayName: "Ali",
  favouritePosition: "any",
  phone: "+60123456701",
  locale: "en",
  role: "player",
  status: "active",
  powers: [],
};

const OWNER: PersonCaller = { ...PERSON, role: "owner" };
const helper = (...powers: PersonCaller["powers"]): PersonCaller => ({
  ...PERSON,
  role: "helper",
  powers,
});

describe("safeNext", () => {
  it.each([
    ["/g/abc?x=1", "/g/abc?x=1"],
    ["/me", "/me"],
    ["%2Fme", "/me"],
    ["%2Fadmin%2Fplayers", "/admin/players"],
  ])("keeps the site path %j as %j", (raw, expected) => {
    expect(safeNext(raw)).toBe(expected);
  });

  it.each([
    "//evil.example",
    "/\\evil.example",
    "%2F%2Fevil.example",
    "%2F%5Cevil.example",
    "https://evil.example",
    "evil.example",
    "/me\nSet-Cookie: x=1",
    "/me%0d%0aSet-Cookie",
    "/me\u0000",
    "/tab\there",
    "%E0%A4%A",
  ])("sends the unsafe value %j home", (raw) => {
    expect(safeNext(raw)).toBe(HOME_PATH);
  });

  it("goes home when next is missing or empty", () => {
    expect(safeNext(undefined)).toBe("/");
    expect(safeNext("")).toBe("/");
  });

  it("decodes only once, so a twice encoded // still goes home", () => {
    expect(safeNext("%252F%252Fevil.example")).toBe(HOME_PATH);
  });
});

describe("signInPath", () => {
  it("sends the caller to sign in with the path encoded as next", () => {
    expect(signInPath("/admin/players")).toBe(
      "/sign-in?next=%2Fadmin%2Fplayers",
    );
  });

  it("round trips through safeNext", () => {
    const path = "/g/abc?x=1&y=2";
    const next = new URL(signInPath(path), "http://localhost").searchParams.get(
      "next",
    );

    expect(safeNext(next ?? undefined)).toBe(path);
  });
});

describe("withSpot", () => {
  it("passes spot=3 on as ?spot=3", () => {
    expect(withSpot("/me", "3")).toBe("/me?spot=3");
  });

  it("adds spot with & when the path already has a query", () => {
    expect(withSpot("/g/abc?x=1", "12")).toBe("/g/abc?x=1&spot=12");
  });

  it("keeps a hash after the spot", () => {
    expect(withSpot("/g/abc#pitch", "3")).toBe("/g/abc?spot=3#pitch");
  });

  it.each(["abc", "0", "03", "-1", "1.5", "12345", "3&admin=1", ""])(
    "drops the spot %j, which is not a whole number from 1 to 9999",
    (spot) => {
      expect(withSpot("/me", spot)).toBe("/me");
    },
  );

  it("leaves next alone when there is no spot", () => {
    expect(withSpot("/me", undefined)).toBe("/me");
  });
});

describe("withWait (spec 0010, AC-3)", () => {
  it.each([
    ["/g/abc", "/g/abc?wait=1"],
    ["/g/abc?x=1", "/g/abc?x=1&wait=1"],
    ["/g/abc#pitch", "/g/abc?wait=1#pitch"],
  ])("turns %s into %s", (path, expected) => {
    expect(withWait(path)).toBe(expected);
  });

  it("comes back through sign in", () => {
    const next = new URL(
      signInPath(withWait("/g/abc")),
      "http://localhost",
    ).searchParams.get("next");

    expect(safeNext(next ?? undefined)).toBe("/g/abc?wait=1");
  });
});

describe("holdsPower", () => {
  it("passes the active owner for every power", () => {
    for (const power of POWERS) {
      expect(holdsPower(OWNER, power)).toBe(true);
    }
  });

  it("passes a helper only for a power they hold", () => {
    const games = helper("games");

    expect(holdsPower(games, "games")).toBe(true);
    expect(holdsPower(games, "players")).toBe(false);
  });

  it("refuses a player even if a power is somehow listed", () => {
    expect(holdsPower({ ...PERSON, powers: ["players"] }, "players")).toBe(
      false,
    );
  });

  it.each(["blocked", "merged", "removed"] as const)(
    "refuses a %s owner or helper",
    (status) => {
      expect(holdsPower({ ...OWNER, status }, "games")).toBe(false);
      expect(holdsPower({ ...helper("games"), status }, "games")).toBe(false);
    },
  );
});

describe("adminGate (AC-14)", () => {
  it("sends a visitor to sign in and back to the page", () => {
    expect(adminGate({ kind: "visitor" }, "/admin/players", "players")).toEqual(
      { kind: "signIn", to: "/sign-in?next=%2Fadmin%2Fplayers" },
    );
  });

  it("sends an unfinished sign in to finish signing in", () => {
    const gate = adminGate(
      { kind: "unfinished", authUserId: "a", phone: "+60123456711" },
      "/admin",
    );

    expect(gate).toEqual({ kind: "signIn", to: "/sign-in?next=%2Fadmin" });
  });

  it("opens every admin page for the owner", () => {
    expect(adminGate(OWNER, "/admin")).toEqual({ kind: "open", caller: OWNER });
    expect(adminGate(OWNER, "/admin/players", "players").kind).toBe("open");
  });

  it("shows Owners only to a player", () => {
    expect(adminGate(PERSON, "/admin")).toEqual({ kind: "noAccess" });
  });

  it("opens /admin for a helper with only Games, but not /admin/players", () => {
    const games = helper("games");

    expect(adminGate(games, "/admin").kind).toBe("open");
    expect(adminGate(games, "/admin/players", "players").kind).toBe("noAccess");
  });

  it("opens /admin/players once the helper holds Players", () => {
    expect(
      adminGate(helper("games", "players"), "/admin/players", "players").kind,
    ).toBe("open");
  });

  it("shows Owners only to a helper with no live power", () => {
    expect(adminGate(helper(), "/admin").kind).toBe("noAccess");
  });

  it("opens a page that names several powers for a helper holding any one of them (spec 0006)", () => {
    const page = ["games", "bookings"] as const;

    expect(adminGate(helper("bookings"), "/admin/games/g", page).kind).toBe(
      "open",
    );
    expect(adminGate(helper("games"), "/admin/games/g", page).kind).toBe(
      "open",
    );
    expect(adminGate(helper("players"), "/admin/games/g", page).kind).toBe(
      "noAccess",
    );
  });

  it("treats an empty list of powers like no power named", () => {
    expect(adminGate(helper("players"), "/admin", []).kind).toBe("open");
    expect(adminGate(PERSON, "/admin", []).kind).toBe("noAccess");
  });

  it("shows Owners only to a blocked helper who still holds powers", () => {
    expect(
      adminGate({ ...helper("games"), status: "blocked" }, "/admin").kind,
    ).toBe("noAccess");
  });
});

describe("isOwner", () => {
  it("is true only for an active owner", () => {
    expect(isOwner(OWNER)).toBe(true);
    expect(isOwner({ ...OWNER, status: "blocked" })).toBe(false);
    expect(isOwner(helper(...POWERS))).toBe(false);
    expect(isOwner(PERSON)).toBe(false);
    expect(isOwner({ kind: "visitor" })).toBe(false);
  });
});

describe("e164FromAuth", () => {
  it("adds the + that Supabase Auth leaves off", () => {
    expect(e164FromAuth("60123456701")).toBe("+60123456701");
  });

  it("keeps a phone that already has its +", () => {
    expect(e164FromAuth(" +60123456701 ")).toBe("+60123456701");
  });

  it.each([undefined, null, "", "   ", 60123456701])(
    "gives undefined for %j",
    (phone) => {
      expect(e164FromAuth(phone)).toBeUndefined();
    },
  );
});

describe("pickMember", () => {
  const row = (id: string, clubId: string) => ({
    id,
    club_id: clubId,
    display_name: id,
    role: "player",
    status: "active",
    favourite_position: null,
  });

  it("picks the default club's row over an earlier one", () => {
    const members = [row("other", "club-2"), row("home", "club-1")];

    expect(pickMember(members, "club-1")?.id).toBe("home");
  });

  it("falls back to the first row when none is in the default club", () => {
    expect(pickMember([row("a", "club-2")], "club-1")?.id).toBe("a");
  });

  it("gives undefined for a person with no member row", () => {
    expect(pickMember([], "club-1")).toBeUndefined();
  });
});
