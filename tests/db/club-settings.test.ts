import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "server-only" throws outside a React Server Component build. The test runs
// the server code directly, so the marker is replaced by an empty module.
vi.mock("server-only", () => ({}));

// Spec 0002 AC-14: the club's time zone and currency come from the club row
// named by DEFAULT_CLUB_ID, with no fallback value. Reads the local database.
async function loadGetClubSettings() {
  vi.resetModules();
  const { getClubSettings } = await import("@/lib/club");
  return getClubSettings;
}

describe("getClubSettings", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("reads the time zone and currency from the default club row", async () => {
    const getClubSettings = await loadGetClubSettings();

    const settings = await getClubSettings();

    expect(settings).toEqual({
      timeZone: "Asia/Kuala_Lumpur",
      currency: "MYR",
    });
  });

  it("throws club.settings_unavailable and logs it when the club row is missing", async () => {
    const missingClubId = crypto.randomUUID();
    vi.stubEnv("DEFAULT_CLUB_ID", missingClubId);
    const getClubSettings = await loadGetClubSettings();

    await expect(getClubSettings()).rejects.toThrow(
      "club.settings_unavailable",
    );

    const logged = vi
      .mocked(console.error)
      .mock.calls.map((call) => JSON.parse(String(call[0])));
    expect(logged).toContainEqual(
      expect.objectContaining({
        level: "error",
        event: "club.settings_unavailable",
        clubId: missingClubId,
      }),
    );
  });
});
