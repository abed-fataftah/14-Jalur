import { describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json" with { type: "json" };
import type { ActivityPerson } from "@/features/activity/queries";
import type { ActivityChange } from "@/features/activity/schemas";

// Spec 0007, AC-4 and AC-15: the one place a recorded change becomes words.
// The next-intl hooks are swapped for next-intl's own translator and
// formatter over messages/en.json, so each sentence below is the one the
// screen shows. Names come from the people passed in, read at display time.

vi.mock("next-intl", async () => {
  const actual = await vi.importActual<typeof import("next-intl")>("next-intl");
  return {
    useLocale: () => "en",
    useFormatter: () => actual.createFormatter({ locale: "en" }),
    useTranslations: (namespace: string) =>
      actual.createTranslator({
        locale: "en",
        messages,
        namespace: namespace as "activity",
      }),
  };
});

// The hook only reads the mocked next-intl functions above, so it runs here
// outside a component; the alias keeps the hook rule from reading it as one.
const { useActivitySentence: activitySentence } =
  await import("@/features/activity/components/activity-sentence");

const ALI = "00000000-0000-4000-8000-0000000000a1";
const SAM = "00000000-0000-4000-8000-0000000000a2";

const ali: ActivityPerson = { personId: ALI, name: "Ali", last4: "1234" };
const sam: ActivityPerson = { personId: SAM, name: "Sam", last4: undefined };

const sentence = activitySentence("MYR");

/** The sentence for a change about these people (Ali by default). */
function say(
  change: ActivityChange | undefined,
  people: readonly ActivityPerson[] = [ali],
): string {
  return sentence(change, people);
}

/** Intl puts a no break space between the currency and the amount. */
function plain(text: string): string {
  return text.replace(/\u00a0/g, " ");
}

describe("booking sentences (AC-4)", () => {
  it("names a member booked on a spot", () => {
    expect(
      say({
        action: "booking_placed",
        slotNo: 4,
        walkUpCreated: false,
        fromWaitlist: false,
      }),
    ).toBe("Booked Ali on spot 4");
  });

  it("names a new walk up added on a spot", () => {
    expect(
      say({
        action: "booking_placed",
        slotNo: 4,
        walkUpCreated: true,
        fromWaitlist: false,
      }),
    ).toBe("Added Ali as a new walk up on spot 4");
  });

  it("names a move from one spot to another", () => {
    expect(say({ action: "booking_moved", fromSlot: 4, toSlot: 7 })).toBe(
      "Moved Ali from spot 4 to spot 7",
    );
  });

  it("names both people in a swap, whatever order the people come in", () => {
    const change: ActivityChange = {
      action: "booking_swapped",
      slotNo: 3,
      otherSlotNo: 8,
      otherPersonId: SAM,
    };

    expect(say(change, [ali, sam])).toBe(
      "Swapped Ali on spot 3 with Sam on spot 8",
    );
    expect(say(change, [sam, ali])).toBe(
      "Swapped Ali on spot 3 with Sam on spot 8",
    );
  });

  it("names a removal and a leave with the spot", () => {
    expect(say({ action: "booking_ended", slotNo: 4, status: "removed" })).toBe(
      "Removed Ali from spot 4",
    );
    expect(
      say({ action: "booking_ended", slotNo: 4, status: "cancelled" }),
    ).toBe("Ali left spot 4");
  });

  it("names an imported removal that kept no spot by the game (AC-13)", () => {
    expect(
      say({ action: "booking_ended", slotNo: undefined, status: "removed" }),
    ).toBe("Removed Ali from the game");
    expect(
      say({ action: "booking_ended", slotNo: undefined, status: "cancelled" }),
    ).toBe("Ali left the game");
  });
});

describe("game sentences (AC-4)", () => {
  it("says a game was made once or weekly", () => {
    expect(say({ action: "game_created", weekly: false })).toBe(
      "Created a game",
    );
    expect(say({ action: "game_created", weekly: true })).toBe(
      "Created a weekly game",
    );
  });

  it("lists the changed columns, the moved players and the series change in one sentence", () => {
    expect(
      say({
        action: "game_updated",
        columns: ["price_sen", "player_limit"],
        moved: 2,
        series: "rewritten",
        repriced: undefined,
        toWaitlist: 0,
      }),
    ).toBe(
      "Changed the price and the player limit, moved 2 players and changed the weekly series",
    );
  });

  it("says one moved player in the singular", () => {
    expect(
      say({
        action: "game_updated",
        columns: ["player_limit"],
        moved: 1,
        series: undefined,
        repriced: undefined,
        toWaitlist: 0,
      }),
    ).toBe("Changed the player limit, moved 1 player");
  });

  it("says Edited the game when no named column changed", () => {
    expect(
      say({
        action: "game_updated",
        columns: [],
        moved: 0,
        series: undefined,
        repriced: undefined,
        toWaitlist: 0,
      }),
    ).toBe("Edited the game");
  });

  it("lists three columns with commas", () => {
    expect(
      say({
        action: "game_updated",
        columns: ["price_sen", "starts_at", "formation"],
        moved: 0,
        series: "started",
        repriced: undefined,
        toWaitlist: 0,
      }),
    ).toBe(
      "Changed the price, the start time, and the formation and started a weekly series",
    );
  });

  it("says a cancel and whether it stopped the series", () => {
    expect(say({ action: "game_cancelled", seriesStopped: false })).toBe(
      "Cancelled the game",
    );
    expect(say({ action: "game_cancelled", seriesStopped: true })).toBe(
      "Cancelled the game and stopped the weekly series",
    );
  });

  it("says the series stopped, the tick opened a game and a field was added", () => {
    expect(say({ action: "series_stopped" })).toBe("Stopped the weekly series");
    expect(say({ action: "game_opened" })).toBe("Opened the next weekly game");
    expect(say({ action: "field_added" })).toBe("Added a field");
  });
});

describe("players and owner sentences (AC-4)", () => {
  it.each([
    ["player", "Made Ali a player"],
    ["helper", "Made Ali a helper"],
    ["owner", "Made Ali the owner"],
  ] as const)("says a role change to %s", (role, words) => {
    expect(say({ action: "role_changed", role })).toBe(words);
  });

  it("lists the powers a change left, with their screen names", () => {
    expect(
      say({ action: "powers_changed", powers: ["bookings", "cash"] }),
    ).toBe("Set Ali's powers to Bookings and Cash");
  });

  it("says when every power was taken away", () => {
    expect(say({ action: "powers_changed", powers: [] })).toBe(
      "Took away all of Ali's powers",
    );
  });

  it("names a phone move by its last 4 digits only (AC-15)", () => {
    expect(say({ action: "phone_moved", last4: "1234" })).toBe(
      "Moved Ali to the number ending 1234",
    );
  });

  it("names both records of a merge, or one name while they read the same", () => {
    const change: ActivityChange = {
      action: "people_merged",
      keepPersonId: ALI,
      mergedPersonId: SAM,
    };

    expect(say(change, [ali, sam])).toBe("Merged Sam into Ali");
    expect(say(change, [ali, { ...sam, name: "Ali" }])).toBe(
      "Merged two records of Ali",
    );
  });

  it("names both people of an undone merge", () => {
    expect(say({ action: "merge_undone" }, [ali, sam])).toBe(
      "Undid the merge of Ali and Sam",
    );
  });

  it("says a sign up, and a sign up that took over a record", () => {
    expect(say({ action: "member_joined", claimed: false })).toBe(
      "Ali signed up",
    );
    expect(say({ action: "member_joined", claimed: true })).toBe(
      "Ali signed up and took over their record",
    );
  });
});

describe("money sentences, in the club currency (AC-4)", () => {
  it("names the charged person, not the payer", () => {
    expect(
      plain(
        say(
          {
            action: "charge_added",
            amountSen: 1000,
            kind: "adjustment",
            personId: SAM,
          },
          [ali, sam],
        ),
      ),
    ).toBe("Charged Sam RM 10.00");
  });

  it("says a booking charge", () => {
    expect(
      plain(
        say({
          action: "charge_added",
          amountSen: 1500,
          kind: "booking",
          personId: ALI,
        }),
      ),
    ).toBe("Charged Ali RM 15.00 for a booking");
  });

  it("names a reversal's person, or the first person on an older row", () => {
    expect(
      plain(
        say({ action: "charge_reversed", amountSen: 900, personId: SAM }, [
          ali,
          sam,
        ]),
      ),
    ).toBe("Reversed a charge of RM 9.00 for Sam");
    expect(
      plain(
        say(
          { action: "charge_reversed", amountSen: 900, personId: undefined },
          [ali, sam],
        ),
      ),
    ).toBe("Reversed a charge of RM 9.00 for Ali");
  });

  it.each([
    ["transfer", "Recorded a bank transfer of RM 15.00 from Ali"],
    ["qr", "Recorded a QR payment of RM 15.00 from Ali"],
    ["cash", "Recorded RM 15.00 in cash from Ali"],
    ["grant", "Gave Ali RM 15.00 of credit"],
  ] as const)("says a %s payment in", (method, words) => {
    expect(
      plain(
        say({
          action: "payment_recorded",
          amountSen: 1500,
          direction: "in",
          method,
        }),
      ),
    ).toBe(words);
  });

  it("says a refund for money out, whatever the method", () => {
    expect(
      plain(
        say({
          action: "payment_recorded",
          amountSen: 500,
          direction: "out",
          method: "cash",
        }),
      ),
    ).toBe("Recorded a refund of RM 5.00 to Ali");
  });

  it("says a payment reversal", () => {
    expect(plain(say({ action: "payment_reversed", amountSen: 900 }))).toBe(
      "Reversed a payment of RM 9.00 for Ali",
    );
  });
});

describe("undo rows and the fallback (AC-4, AC-11, AC-15)", () => {
  it("reads an undo as Undo of: the original sentence", () => {
    expect(
      say({
        action: "undo",
        original: { action: "booking_ended", slotNo: 4, status: "removed" },
      }),
    ).toBe("Undo of: Removed Ali from spot 4");
  });

  it("reads an undo whose original can't be shown with the fallback inside", () => {
    expect(say({ action: "undo", original: undefined })).toBe(
      "Undo of: A change that can not be shown",
    );
  });

  it("reads a change that does not parse as the fallback sentence", () => {
    expect(say(undefined)).toBe("A change that can not be shown");
  });

  it("says Someone when a person's name can't be read", () => {
    expect(say({ action: "booking_moved", fromSlot: 1, toSlot: 2 }, [])).toBe(
      "Moved Someone from spot 1 to spot 2",
    );
    expect(
      say({ action: "booking_moved", fromSlot: 1, toSlot: 2 }, [
        { personId: ALI, name: undefined, last4: undefined },
      ]),
    ).toBe("Moved Someone from spot 1 to spot 2");
  });

  it("never puts a phone into a sentence it was not asked to", () => {
    const people = [{ ...ali, last4: "6789" }];

    expect(
      say(
        {
          action: "booking_placed",
          slotNo: 1,
          walkUpCreated: true,
          fromWaitlist: false,
        },
        people,
      ),
    ).not.toContain("6789");
  });
});

describe("waitlist sentences (spec 0010, AC-24)", () => {
  it("tells a spot turned down from leaving the queue", () => {
    const left = say({ action: "waitlist_left", status: "left" });
    const passed = say({ action: "waitlist_left", status: "passed" });

    expect(left).toContain("Ali");
    expect(passed).toContain("Ali");
    expect(left).not.toBe(passed);
  });

  it.each<readonly [ActivityChange, string]>([
    [{ action: "waitlist_joined" }, "Put Ali on the waitlist"],
    [
      { action: "waitlist_moved", fromRank: 3, toRank: 1 },
      "Moved Ali on the waitlist from number 3 to number 1",
    ],
    [{ action: "waitlist_removed", rank: 2 }, "Removed Ali from the waitlist"],
    [
      {
        action: "waitlist_settings_changed",
        offerMinutes: 30,
        rushHours: 1,
      },
      "Set waitlist offers to 30 minutes, and told everyone at once from 1 hour before kickoff",
    ],
  ])("%o", (change, text) => {
    expect(say(change)).toBe(text);
  });

  it("says a booking came from the waitlist", () => {
    const placed = {
      action: "booking_placed",
      slotNo: 4,
      walkUpCreated: false,
    } as const;

    expect(say({ ...placed, fromWaitlist: true })).toMatch(/waitlist/i);
    expect(say({ ...placed, fromWaitlist: false })).not.toMatch(/waitlist/i);
  });
});
