import { describe, expect, it } from "vitest";
import {
  parseWaitlistButton,
  requestIdFromSid,
  waitlistAnswerSchema,
  waitlistFailedText,
  waitlistReplyText,
  type WaitlistAnswer,
} from "@/lib/notify/waitlist-reply";

// Spec 0010: reading a WhatsApp button and the one answer to it (AC-12 to
// AC-15). Everything here is pure.

const SITE = "https://club.test";
const GAME = "00000000-0000-4000-8000-0000000000a1";
const BOOKING = "00000000-0000-4000-8000-0000000000b1";
const ENTRY = "00000000-0000-4000-8000-0000000000e1";

describe("parseWaitlistButton (AC-12, AC-15)", () => {
  it("reads both answers and the waiting place", () => {
    expect(parseWaitlistButton(`waitlist:yes:${ENTRY}`)).toEqual({
      answer: "yes",
      entryId: ENTRY,
    });
    expect(parseWaitlistButton(`waitlist:no:${ENTRY}`)?.answer).toBe("no");
  });

  it.each([
    undefined,
    "",
    "yes",
    "Yes, book me",
    `waitlist:maybe:${ENTRY}`,
    "waitlist:yes:",
    "waitlist:yes:not-a-uuid",
    `waitlist:yes:${ENTRY}:more`,
    ` waitlist:yes:${ENTRY}`,
    `other:yes:${ENTRY}`,
  ])("ignores %j", (payload) => {
    expect(parseWaitlistButton(payload)).toBeUndefined();
  });
});

describe("requestIdFromSid (AC-14)", () => {
  it("gives the same version 5 id for the same message, another for another", () => {
    const id = requestIdFromSid("SM1");

    expect(requestIdFromSid("SM1")).toBe(id);
    expect(requestIdFromSid("SM2")).not.toBe(id);
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

function booked(values: object = {}): WaitlistAnswer {
  return waitlistAnswerSchema.parse({
    result: "booked",
    locale: "en",
    game_id: GAME,
    booking_id: BOOKING,
    notice_id: ENTRY,
    club_time_zone: "Asia/Kuala_Lumpur",
    currency: "MYR",
    values: {
      starts_at: "2026-12-30T13:00:00Z",
      field_name: "Seed Field",
      price_sen: 1500,
      slot_no: 2,
      slot_role: "defender",
      booked_by_admin: false,
      payable: true,
      hold_until: null,
      ...values,
    },
  });
}

const say = (answer: WaitlistAnswer) =>
  waitlistReplyText(answer, SITE).replace(/\u00a0/g, " ");

describe("the booked answer (AC-14)", () => {
  it("names the time, field, spot and price, with the pay link", () => {
    const text = say(booked());

    expect(text).toContain(
      "You're in! Wed 30 Dec, 9:00 PM at Seed Field, spot 2 (Defender). Price RM 15.00.",
    );
    expect(text).toContain(`Pay here: ${SITE}/pay?booking=${BOOKING}`);
  });

  it("adds the pay by time on a pay first game", () => {
    expect(say(booked({ hold_until: "2026-12-30T10:30:00Z" }))).toContain(
      "6:30 PM",
    );
    expect(say(booked())).not.toContain("6:30 PM");
  });

  it("links to the game, not to paying, when nothing is owed", () => {
    const text = say(booked({ payable: false }));

    expect(text).toContain(`Game details: ${SITE}/g/${GAME}`);
    expect(text).not.toContain("/pay");
  });

  it("names the person a parent answered for", () => {
    expect(say(booked({ about_name: "Adam" }))).toContain("Adam is in!");
  });
});

describe("every other answer (AC-14)", () => {
  const RESULTS = [
    "passed",
    "already_booked",
    "not_waiting",
    "spot_gone",
    "cannot_book",
    "game_cancelled",
    "game_started",
  ] as const;

  it("gives each its own words, with the game link", () => {
    const texts = RESULTS.map((result) =>
      say({ result, locale: "en", game_id: GAME }),
    );

    expect(new Set(texts).size).toBe(RESULTS.length);
    for (const text of texts) {
      expect(text).toContain(`${SITE}/g/${GAME}`);
    }
  });

  it("sends someone who must pay first to their money page", () => {
    expect(
      say({ result: "payment_overdue", locale: "en", game_id: GAME }),
    ).toContain(`${SITE}/me/money`);
  });

  it("links to the front page when the game is not theirs to know", () => {
    const text = say({ result: "not_waiting", locale: "en", game_id: null });

    expect(text.endsWith(`${SITE}/`)).toBe(true);
  });

  it("points to the app when the tap could not be saved", () => {
    expect(waitlistFailedText(SITE)).toContain(`${SITE}/`);
  });

  it("does not read a booked answer without its booking", () => {
    expect(
      waitlistAnswerSchema.safeParse({ result: "booked", locale: "en" })
        .success,
    ).toBe(false);
  });
});
