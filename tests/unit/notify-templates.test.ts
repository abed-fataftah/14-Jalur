import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { autoReplyText } from "@/lib/notify/auto-reply";
import { toNoticeFailure } from "@/lib/notify/failures";
import { NOTICE_KINDS, type TemplateName } from "@/lib/notify/kinds";
import { noticePath, siteLink } from "@/lib/notify/links";
import {
  TEMPLATE_VARIABLE_COUNTS,
  templateVariables,
} from "@/lib/notify/templates";

// Spec 0009, what a WhatsApp message says. The template bodies come from the
// setup document the owner copies into Twilio, so a body and its variables
// can never drift apart: each test reads the whole message a player gets.

const GAME = "00000000-0000-4000-8000-0000000000a1";
const BOOKING = "00000000-0000-4000-8000-0000000000b1";
/** The moment the messages are made, before every kickoff below. */
const NOW = new Date("2026-12-29T00:00:00Z");
const ENTRY = "00000000-0000-4000-8000-0000000000e1";
const KICKOFF = "2026-12-30T13:00:00Z";
const DOC = readFileSync("docs/setup/whatsapp-templates.md", "utf8");

const bodies = Object.fromEntries(
  DOC.split(/^## /m)
    .slice(1)
    .map((part) => [
      part.slice(0, part.indexOf("\n")).trim(),
      /^> (.+)$/m.exec(part)?.[1] ?? "",
    ]),
);

/** The button ids of a template with buttons (spec 0010, AC-12). */
const buttons = Object.fromEntries(
  DOC.split(/^## /m)
    .slice(1)
    .map((part) => [
      part.slice(0, part.indexOf("\n")).trim(),
      /^Buttons: (.+)$/m.exec(part)?.[1] ?? "",
    ]),
);

function build(template: TemplateName, values: unknown) {
  return templateVariables(template, values, {
    locale: "en",
    timeZone: "Asia/Kuala_Lumpur",
    currency: "MYR",
    siteUrl: "https://club.test/",
    gameId: GAME,
    bookingId: BOOKING,
    now: NOW,
  });
}

/** The full message: the template body with its variables filled in. */
function message(template: TemplateName, values: unknown): string {
  const built = build(template, values);
  if (!built.ok) {
    throw new Error(built.error);
  }
  return (bodies[template] ?? "")
    .replace(
      /\{\{(\d+)\}\}/g,
      (_, n: string) => built.variables[n] ?? "MISSING",
    )
    .replace(/\u00a0/g, " ");
}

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
const overdue = {
  total_sen: 3000,
  games: [
    { starts_at: "2026-12-23T13:00:00Z", amount_sen: 1500 },
    { starts_at: KICKOFF, amount_sen: 1500 },
  ],
};

const CASES: Readonly<Record<TemplateName, readonly [unknown, string]>> = {
  booking_received: [
    booking,
    `Booking received for you. Wed 30 Dec, 9:00 PM at Seed Field, spot 2 (Defender). Price RM 15.00. Game details: https://club.test/g/${GAME}`,
  ],
  booking_received_pay: [
    { ...booking, payable: true, hold_until: "2026-12-30T13:30:00Z" },
    `Booking received for you. Wed 30 Dec, 9:00 PM at Seed Field, spot 2 (Defender). RM 15.00 to pay. Pay by 9:30 PM or the spot is freed. Pay here: https://club.test/pay?booking=${BOOKING}`,
  ],
  booking_moved: [
    {
      ...game,
      from_slot_no: 3,
      from_slot_role: "any",
      to_slot_no: 5,
      to_slot_role: "defender",
    },
    `Spot changed for you. Wed 30 Dec, 9:00 PM at Seed Field: moved from spot 3 to spot 5 (Defender) by an admin. Game details: https://club.test/g/${GAME}`,
  ],
  booking_removed: [
    game,
    `Booking removed for you. An admin removed the booking for Wed 30 Dec, 9:00 PM at Seed Field. Game details: https://club.test/g/${GAME}`,
  ],
  game_changed: [
    {
      starts_at: "2026-12-30T14:00:00Z",
      before: { starts_at: KICKOFF, price_sen: 1500 },
      after: { starts_at: "2026-12-30T14:00:00Z", price_sen: 2000 },
    },
    `Game changed for you. The game on Wed 30 Dec, 9:00 PM now has kickoff Wed 30 Dec, 10:00 PM (was Wed 30 Dec, 9:00 PM), price RM 20.00 (was RM 15.00). Game details: https://club.test/g/${GAME}`,
  ],
  game_cancelled: [
    game,
    `Game cancelled for you. The game on Wed 30 Dec, 9:00 PM at Seed Field will not go ahead. Game details: https://club.test/g/${GAME}`,
  ],
  game_reminder: [
    { ...game, slot_no: 2, slot_role: "defender" },
    `Game reminder for you. Wed 30 Dec, 9:00 PM at Seed Field, spot 2 (Defender). Game details: https://club.test/g/${GAME}`,
  ],
  next_game_open: [
    { ...game, price_sen: 1500 },
    `Next week's game is open for you. Wed 30 Dec, 9:00 PM at Seed Field. Price RM 15.00. Book here: https://club.test/g/${GAME}`,
  ],
  receipt_approved: [
    {
      amount_received_sen: 3000,
      credit_sen: 500,
      covered: [
        { starts_at: KICKOFF, amount_sen: 1500 },
        { starts_at: null, amount_sen: 1000 },
      ],
      paid_by_name: "Ali",
    },
    "Payment approved for you: RM 30.00 received from Ali, covering the game on Wed 30 Dec (RM 15.00), money owed (RM 10.00), RM 5.00 kept as credit. Details: https://club.test/me/money",
  ],
  receipt_rejected: [
    { reason: "unreadable", amount_claimed_sen: 1500 },
    `Receipt not accepted for you. The receipt for RM 15.00 was rejected: Can't read the picture. Please send a new one here: https://club.test/pay?booking=${BOOKING}`,
  ],
  hold_expired: [
    game,
    `Spot freed for you. The time to pay for Wed 30 Dec, 9:00 PM at Seed Field ran out, so the spot was freed. Game details: https://club.test/g/${GAME}`,
  ],
  payment_overdue: [
    { ...overdue, blocked: false },
    "Payment overdue for you: RM 30.00 for Wed 23 Dec (RM 15.00), Wed 30 Dec (RM 15.00). Please pay soon so you can keep booking. Pay here: https://club.test/me/money",
  ],
  block_warning: [
    { ...overdue, block_on: "2027-01-11" },
    "Last day to pay for you: RM 30.00 for Wed 23 Dec (RM 15.00), Wed 30 Dec (RM 15.00). From Mon 11 Jan, booking is blocked until it is paid. Pay here: https://club.test/me/money",
  ],
  unpaid_reminder: [
    { ...game, amount_sen: 1500 },
    `Payment reminder for you: RM 15.00 is still owed for the game on Wed 30 Dec, 9:00 PM at Seed Field. Pay here: https://club.test/pay?booking=${BOOKING}`,
  ],
  waitlist_offer: [
    {
      ...game,
      price_sen: 1500,
      slot_no: 2,
      slot_role: "defender",
      expires_at: "2026-12-29T12:40:00Z",
      entry_id: ENTRY,
    },
    "A spot is free for you: Wed 30 Dec, 9:00 PM at Seed Field, spot 2 (Defender), RM 15.00. It is held until Tue 29 Dec, 8:40 PM. You can leave free until kickoff. Tap a button to answer.",
  ],
  waitlist_rush: [
    { ...game, price_sen: 1500, entry_id: ENTRY },
    "A spot is free for you: Wed 30 Dec, 9:00 PM at Seed Field, RM 15.00. Everyone waiting got this message, and the first to book gets it. Tap a button to answer.",
  ],
  waitlist_withdrawn: [
    game,
    `Waitlist update for you: the spot offered on Wed 30 Dec, 9:00 PM at Seed Field is not free any more. The place on the waitlist stays. See the game at https://club.test/g/${GAME} any time.`,
  ],
  waitlist_removed: [
    game,
    `Waitlist update for you: an admin removed the place on the waitlist on Wed 30 Dec, 9:00 PM at Seed Field. See the game at https://club.test/g/${GAME} any time.`,
  ],
  handover_offered: [
    {
      ...game,
      from_name: "Ali",
      price_sen: 1500,
      free_until: "2026-12-29T13:00:00Z",
      handover_id: ENTRY,
    },
    `Spot offer for you: Ali offers their spot on Wed 30 Dec, 9:00 PM at Seed Field, for RM 15.00. Leave free until Tue 29 Dec, 9:00 PM. Answer in the app at https://club.test/g/${GAME} before kickoff.`,
  ],
  handover_answered: [
    { ...game, to_name: "Ali", accepted: true },
    `Spot offer update for you: Ali took the spot on Wed 30 Dec, 9:00 PM. See the game at https://club.test/g/${GAME} any time.`,
  ],
  late_drop_refilled: [
    { ...game, amount_sen: 1500 },
    `Good news for you: someone took a spot in the game on Wed 30 Dec, 9:00 PM at Seed Field, so the RM 15.00 for dropping out late is not owed any more. See the money page at https://club.test/me/money any time.`,
  ],
  no_show_marked: [
    { ...game, owes_sen: 1500 },
    `No show for you: the game on Wed 30 Dec, 9:00 PM at Seed Field was marked as missed. RM 15.00 is still owed for it. See the game at https://club.test/g/${GAME} any time.`,
  ],
  game_stopped: [
    { ...game, price_sen: 750, stop_price_sen: 750, credit_sen: 750 },
    `Game stopped early for you: the game on Wed 30 Dec, 9:00 PM at Seed Field now costs RM 7.50. RM 7.50 is back on your balance. See the money page at https://club.test/me/money any time.`,
  ],
  refund_sent: [
    { amount_sen: 2000, method: "transfer", payment_id: ENTRY },
    `Refund for you: the club sent back RM 20.00 by bank transfer. See the money page at https://club.test/me/money any time.`,
  ],
  moved_to_waitlist: [
    { ...game, rank: 1, entry_id: ENTRY },
    `Game update for you: the game on Wed 30 Dec, 9:00 PM at Seed Field now has fewer spots, so the booking moved to place 1 on the waitlist. Nothing is owed for it. See the game at https://club.test/g/${GAME} any time.`,
  ],
  booking_received_until: [
    { ...booking, free_until: "2026-12-29T13:00:00Z" },
    `Booking received for you. Wed 30 Dec, 9:00 PM at Seed Field, spot 2 (Defender). Price RM 15.00. Leave free until Tue 29 Dec, 9:00 PM. Game details: https://club.test/g/${GAME}`,
  ],
  booking_received_pay_until: [
    { ...booking, payable: true, free_until: "2026-12-29T13:00:00Z" },
    `Booking received for you. Wed 30 Dec, 9:00 PM at Seed Field, spot 2 (Defender). RM 15.00 to pay. Pay before or after the game, whichever suits you. Leave free until Tue 29 Dec, 9:00 PM. Pay here: https://club.test/pay?booking=${BOOKING}`,
  ],
  game_reminder_free: [
    {
      ...game,
      slot_no: 2,
      slot_role: "defender",
      free_until: "2026-12-29T13:00:00Z",
    },
    `Game reminder for you. Wed 30 Dec, 9:00 PM at Seed Field, spot 2 (Defender). Leave free until Tue 29 Dec, 9:00 PM. Game details: https://club.test/g/${GAME}`,
  ],
  game_changed_until: [
    {
      starts_at: KICKOFF,
      before: { price_sen: 1500 },
      after: { price_sen: 2000 },
      free_until: "2026-12-29T13:00:00Z",
    },
    `Game changed for you. The game on Wed 30 Dec, 9:00 PM now has price RM 20.00 (was RM 15.00). Leave free until Tue 29 Dec, 9:00 PM. Game details: https://club.test/g/${GAME}`,
  ],
  game_cancelled_credit: [
    { ...game, credit_sen: 1500 },
    `Game cancelled for you. The game on Wed 30 Dec, 9:00 PM at Seed Field will not go ahead. RM 15.00 is back on your balance. Game details: https://club.test/g/${GAME}`,
  ],
  booking_removed_owes: [
    { ...game, owes_sen: 1500 },
    `Booking removed for you. An admin removed the booking for Wed 30 Dec, 9:00 PM at Seed Field after the free leaving time, so RM 15.00 is still owed. Game details: https://club.test/g/${GAME}`,
  ],
  waitlist_not_filled: [
    game,
    `Waitlist update for you: no spot opened on Wed 30 Dec, 9:00 PM at Seed Field. See the game at https://club.test/g/${GAME} any time.`,
  ],
};

const TEMPLATES = Object.keys(CASES) as TemplateName[];

describe("templateVariables (AC-18)", () => {
  it.each(TEMPLATES)("%s reads as its document says", (template) => {
    const [values, text] = CASES[template];
    expect(message(template, values)).toBe(text);
  });

  it.each(TEMPLATES)("%s has as many variables as its body", (template) => {
    const built = build(template, CASES[template][0]);
    const inBody = new Set(
      `${bodies[template]} ${buttons[template]}`.match(/\{\{\d+\}\}/g),
    ).size;

    expect(inBody).toBe(TEMPLATE_VARIABLE_COUNTS[template]);
    expect(built.ok && Object.keys(built.variables)).toHaveLength(inBody);
  });

  it.each(TEMPLATES)("%s names the person it is about (AC-15)", (template) => {
    const text = message(template, {
      ...(CASES[template][0] as object),
      about_name: "Adam",
    });
    expect(text).toContain("for Adam");
    expect(text).not.toContain("for you");
  });

  it.each(TEMPLATES)("%s refuses values it cannot read", (template) => {
    expect(build(template, { starts_at: 5 })).toEqual({
      ok: false,
      error: "values_unreadable",
    });
  });

  it("covers every template in the setup document", () => {
    expect(Object.keys(bodies).sort()).toEqual([...TEMPLATES].sort());
  });

  it("says pay before or after when there is no timer", () => {
    expect(
      message("booking_received_pay", { ...booking, payable: true }),
    ).toContain("Pay before or after the game, whichever suits you.");
  });

  it("says booking is blocked once it is (AC-10)", () => {
    expect(message("payment_overdue", { ...overdue, blocked: true })).toContain(
      "Booking is blocked until it is paid.",
    );
  });
});

describe("toNoticeFailure (AC-19)", () => {
  it.each([
    [21211, "invalid_number"],
    [21614, "invalid_number"],
    [63003, "not_on_whatsapp"],
    [63024, "not_on_whatsapp"],
    [63049, "blocked_by_user"],
    [63032, "blocked_by_user"],
    [63016, "template_rejected"],
    [63027, "template_rejected"],
    [21408, "outside_allowed_countries"],
    [21612, "outside_allowed_countries"],
  ])("%i is %s for good", (code, reason) => {
    const failure = { reason, permanent: true };
    expect(toNoticeFailure({ code })).toEqual(failure);
    expect(toNoticeFailure(String(code))).toEqual(failure);
  });

  it.each([20429, 20500, 20503, 63018, "ECONNRESET", "ETIMEDOUT", "ENOTFOUND"])(
    "%s is tried again",
    (code) => {
      expect(toNoticeFailure({ code })).toEqual({
        reason: "twilio_unavailable",
        permanent: false,
      });
    },
  );

  it.each([{ code: 99999 }, new Error("odd"), undefined, null, "words"])(
    "%s is unknown and tried again",
    (error) => {
      expect(toNoticeFailure(error)).toEqual({
        reason: "unknown",
        permanent: false,
      });
    },
  );
});

describe("noticePath", () => {
  const path = (
    kind: (typeof NOTICE_KINDS)[number],
    change: {
      gameId?: undefined;
      bookingId?: undefined;
      payable?: boolean;
    } = {},
  ) =>
    noticePath({
      kind,
      gameId: GAME,
      bookingId: BOOKING,
      payable: false,
      ...change,
    });

  it("sends a player to pay only while something is owed", () => {
    expect(path("booking_received", { payable: true })).toBe(
      `/pay?booking=${BOOKING}`,
    );
    expect(path("booking_received")).toBe(`/g/${GAME}`);
  });

  it("falls back when the notice points at nothing", () => {
    expect(path("game_cancelled", { gameId: undefined })).toBe("/notices");
    expect(path("receipt_rejected", { bookingId: undefined })).toBe("/pay");
  });

  it("gives every kind a path inside the app", () => {
    for (const kind of NOTICE_KINDS) {
      // The owner's late drop notice (spec 0011, AC-30) opens the owner's game page.
      expect(path(kind)).toMatch(/^\/(g|pay|me|notices|admin\/games)/);
    }
    expect(siteLink("https://club.test//", "/pay")).toBe(
      "https://club.test/pay",
    );
  });
});

describe("autoReplyText (AC-22)", () => {
  const owner = { owner_name: "Hakim", owner_phone: "+60123456701" };

  it("gives a member the owner's name and number", () => {
    const text = autoReplyText({
      reply: true,
      known: true,
      locale: "en",
      ...owner,
    });
    expect(text).toContain("Hakim");
    expect(text).toContain("+60123456701");
  });

  it("gives a stranger no personal details", () => {
    const text = autoReplyText({
      reply: true,
      known: false,
      locale: "en",
      ...owner,
    });
    expect(text).toBeTruthy();
    expect(text).not.toContain("Hakim");
    expect(text).not.toContain("+60");
  });

  it("says nothing when no reply is due", () => {
    expect(autoReplyText({ reply: false })).toBeUndefined();
  });
});
