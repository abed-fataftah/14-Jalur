import { describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json" with { type: "json" };
import { parseNoticeValues, type NoticeKind } from "@/lib/notify/kinds";

// Spec 0009, AC-15 and AC-16: the one place a notice becomes words in the
// app. As in activity-sentence.test.ts, the next-intl hooks are swapped for
// its own translator over messages/en.json.

vi.mock("next-intl", async () => {
  const actual = await vi.importActual<typeof import("next-intl")>("next-intl");
  return {
    useLocale: () => "en",
    useTranslations: (namespace: string) =>
      actual.createTranslator({
        locale: "en",
        messages,
        namespace: namespace as "notices",
      }),
  };
});

// The alias keeps the hook rule from reading it as a hook call.
const { useNoticeSentence: noticeSentence } =
  await import("@/features/notices/components/notice-sentence");

const sentence = noticeSentence("Asia/Kuala_Lumpur", "MYR");

/** What the list shows for these stored values. */
function say(kind: NoticeKind, values: object): string {
  return sentence(parseNoticeValues(kind, values)).replace(/\u00a0/g, " ");
}

const KICKOFF = "2026-12-30T13:00:00Z";
const game = { starts_at: KICKOFF, field_name: "Seed Field" };
const booking = {
  ...game,
  price_sen: 1500,
  slot_no: 2,
  slot_role: "defender",
  booked_by_admin: false,
  payable: false,
  hold_until: null,
};
const games = [{ starts_at: KICKOFF, amount_sen: 1500 }];

const CASES: readonly (readonly [NoticeKind, object, string])[] = [
  [
    "booking_received",
    booking,
    "You are booked on spot 2 (Defender) for Wed 30 Dec, 9:00 PM at Seed Field.",
  ],
  [
    "booking_received",
    { ...booking, booked_by_admin: true, payable: true },
    "An admin booked you on spot 2 (Defender) for Wed 30 Dec, 9:00 PM at Seed Field. RM 15.00 to pay.",
  ],
  [
    "booking_received",
    { ...booking, payable: true, hold_until: "2026-12-30T13:30:00Z" },
    "You are booked on spot 2 (Defender) for Wed 30 Dec, 9:00 PM at Seed Field. RM 15.00 to pay. Pay by 9:30 PM or the spot is freed.",
  ],
  [
    "booking_moved",
    {
      ...game,
      from_slot_no: 3,
      from_slot_role: "any",
      to_slot_no: 5,
      to_slot_role: "defender",
    },
    "An admin moved you from spot 3 to spot 5 (Defender) for Wed 30 Dec, 9:00 PM at Seed Field.",
  ],
  [
    "booking_removed",
    game,
    "An admin removed your booking for Wed 30 Dec, 9:00 PM at Seed Field.",
  ],
  [
    "game_changed",
    {
      starts_at: KICKOFF,
      before: { field_name: "Seed Field" },
      after: { field_name: "North Field" },
    },
    "Your game on Wed 30 Dec, 9:00 PM has changed: field North Field (was Seed Field).",
  ],
  [
    "game_cancelled",
    game,
    "Your game on Wed 30 Dec, 9:00 PM at Seed Field is cancelled.",
  ],
  [
    "game_reminder",
    { ...game, slot_no: 2, slot_role: "defender" },
    "Reminder: you play Wed 30 Dec, 9:00 PM at Seed Field, spot 2 (Defender).",
  ],
  [
    "next_game_open",
    { ...game, price_sen: 1500 },
    "Next week's game is open: Wed 30 Dec, 9:00 PM at Seed Field, RM 15.00. Book your spot.",
  ],
  [
    "receipt_approved",
    {
      amount_received_sen: 1500,
      credit_sen: 0,
      covered: games,
    },
    "Your receipt was approved: RM 15.00 received, covering the game on Wed 30 Dec (RM 15.00).",
  ],
  [
    "receipt_approved",
    {
      amount_received_sen: 1500,
      credit_sen: 0,
      covered: games,
      paid_by_name: "Ali",
    },
    "Ali paid RM 15.00 for you, covering the game on Wed 30 Dec (RM 15.00).",
  ],
  [
    "receipt_rejected",
    { reason: "unreadable", amount_claimed_sen: 1500 },
    "Your receipt for RM 15.00 was rejected: Can't read the picture. Please send a new one.",
  ],
  [
    "hold_expired",
    game,
    "The time to pay for Wed 30 Dec, 9:00 PM at Seed Field ran out, so your spot was freed.",
  ],
  [
    "payment_overdue",
    { total_sen: 1500, games, blocked: true },
    "RM 15.00 is overdue: Wed 30 Dec (RM 15.00). Booking is blocked until it is paid.",
  ],
  [
    "block_warning",
    { total_sen: 1500, games, block_on: "2027-01-11" },
    "Last day to pay RM 15.00 for Wed 30 Dec (RM 15.00). Booking is blocked from Mon 11 Jan until it is paid.",
  ],
  [
    "unpaid_reminder",
    { ...game, amount_sen: 1500 },
    "RM 15.00 is still owed for your game on Wed 30 Dec, 9:00 PM at Seed Field.",
  ],
];

const ENTRY = "00000000-0000-4000-8000-0000000000e1";

/** The waitlist kinds (spec 0010) and the facts each sentence must hold. */
const WAITLIST: readonly (readonly [NoticeKind, object, readonly string[]])[] =
  [
    [
      "waitlist_offer",
      {
        ...game,
        price_sen: 1500,
        slot_no: 2,
        slot_role: "defender",
        expires_at: "2026-12-29T12:40:00Z",
        entry_id: ENTRY,
      },
      ["spot 2 (Defender)", "RM 15.00", "Tue 29 Dec, 8:40 PM"],
    ],
    [
      "waitlist_rush",
      { ...game, price_sen: 1500, entry_id: ENTRY },
      ["RM 15.00"],
    ],
    ["waitlist_withdrawn", game, []],
    ["waitlist_removed", game, []],
    ["waitlist_not_filled", game, []],
  ];

describe("waitlist notice sentences (spec 0010)", () => {
  it.each(WAITLIST)("%s says what and when", (kind, values, facts) => {
    const text = say(kind, values);

    for (const fact of ["Wed 30 Dec, 9:00 PM", "Seed Field", ...facts]) {
      expect(text).toContain(fact);
    }
    expect(say(kind, { ...values, about_name: "Adam" })).toContain("Adam");
  });
});

describe("notice sentences (AC-16)", () => {
  it.each(CASES)("%s %#", (kind, values, text) => {
    expect(say(kind, values)).toBe(text);
  });

  it.each(CASES)("%s %# names someone else (AC-15)", (kind, values) => {
    expect(say(kind, { ...values, about_name: "Adam" })).toContain("Adam");
  });

  it("falls back to a plain line for values it cannot read", () => {
    expect(say("game_cancelled", { starts_at: 5 })).toBe(
      "An update about your games.",
    );
  });
});
