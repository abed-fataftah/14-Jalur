import { createTranslator } from "next-intl";
import type { z } from "zod";
import messages from "../../../messages/en.json" with { type: "json" };
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import {
  bookingMovedValuesSchema,
  bookingReceivedValuesSchema,
  gameChangedValuesSchema,
  gameOnlyValuesSchema,
  gameReminderValuesSchema,
  nextGameOpenValuesSchema,
  type BookingMovedValues,
  type BookingReceivedValues,
  type GameChangedValues,
  type GameOnlyValues,
  type GameReminderValues,
  type NextGameOpenValues,
  type TemplateName,
} from "./kinds";
import { siteLink } from "./links";

/** What a template needs besides the notice's own values. */
export type TemplateContext = {
  /** The receiver's language (the template's locale). */
  readonly locale: string;
  readonly timeZone: string;
  readonly currency: string;
  /** NEXT_PUBLIC_SITE_URL. */
  readonly siteUrl: string;
  readonly gameId: string | undefined;
  readonly bookingId: string | undefined;
};

/** Twilio's numbered template variables: "1", "2", ... */
export type TemplateVariables = Readonly<Record<string, string>>;

/**
 * How many variables each template takes. Kept equal to the template text in
 * docs/setup/whatsapp-templates.md; a unit test checks it per template.
 */
export const TEMPLATE_VARIABLE_COUNTS: Readonly<
  Partial<Record<TemplateName, number>>
> = {
  booking_received: 6,
  booking_received_pay: 7,
  booking_moved: 6,
  booking_removed: 4,
  game_changed: 4,
  game_cancelled: 4,
  game_reminder: 5,
  next_game_open: 5,
};

type SpotRole = BookingReceivedValues["slot_role"];

/** The words every template is made of, in the receiver's language. */
function wordsFor(ctx: TemplateContext) {
  // English is the only language in this slice (design.md, Languages).
  const t = createTranslator({ locale: "en", messages, namespace: "notify" });
  const tRole = createTranslator({ locale: "en", messages, namespace: "role" });
  const when = (iso: string): string => {
    const words = dateWords(iso, ctx.timeZone, ctx.locale);
    return t("when", {
      weekday: words.weekdayShort,
      day: words.day,
      month: words.monthShort,
      time: words.time,
    });
  };
  return {
    t,
    when,
    who: (aboutName: string | undefined): string => aboutName ?? t("whoSelf"),
    spot: (slot: number, role: SpotRole): string =>
      role === "any"
        ? t("spotAny", { slot })
        : t("spot", { slot, role: tRole(role) }),
    money: (sen: number): string => formatMoney(sen, ctx.currency, ctx.locale),
    gameLink: (): string =>
      siteLink(
        ctx.siteUrl,
        ctx.gameId === undefined ? "/notices" : `/g/${ctx.gameId}`,
      ),
  };
}

function numbered(values: readonly string[]): TemplateVariables {
  return Object.fromEntries(
    values.map((value, index) => [String(index + 1), value]),
  );
}

function bookingReceived(
  template: "booking_received" | "booking_received_pay",
  values: BookingReceivedValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  const head = [
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.spot(values.slot_no, values.slot_role),
    w.money(values.price_sen),
  ];

  if (template === "booking_received") {
    return numbered([...head, w.gameLink()]);
  }

  const payNote =
    values.hold_until === null
      ? w.t("payLater")
      : w.t("payBy", {
          time: dateWords(values.hold_until, ctx.timeZone, ctx.locale).time,
        });
  const payPath =
    ctx.bookingId === undefined ? "/pay" : `/pay?booking=${ctx.bookingId}`;
  return numbered([...head, payNote, siteLink(ctx.siteUrl, payPath)]);
}

function bookingMoved(
  values: BookingMovedValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.spot(values.from_slot_no, values.from_slot_role),
    w.spot(values.to_slot_no, values.to_slot_role),
    w.gameLink(),
  ]);
}

/** booking_removed and game_cancelled: who, kickoff, field, link. */
function gameOnly(
  values: GameOnlyValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.gameLink(),
  ]);
}

/**
 * The changes of a game edit in words: each changed value after, with what
 * it was. The in app sentence (notice-sentence.ts) says it the same way.
 */
function gameChanges(values: GameChangedValues, ctx: TemplateContext): string {
  const w = wordsFor(ctx);
  const { before, after } = values;
  return [
    before.starts_at !== undefined && after.starts_at !== undefined
      ? w.t("change.kickoff", {
          before: w.when(before.starts_at),
          after: w.when(after.starts_at),
        })
      : undefined,
    before.field_name !== undefined && after.field_name !== undefined
      ? w.t("change.field", {
          before: before.field_name,
          after: after.field_name,
        })
      : undefined,
    before.price_sen !== undefined && after.price_sen !== undefined
      ? w.t("change.price", {
          before: w.money(before.price_sen),
          after: w.money(after.price_sen),
        })
      : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(w.t("change.separator"));
}

function gameChanged(
  values: GameChangedValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    // Players know the game by the kickoff it had before the change.
    w.when(values.before.starts_at ?? values.starts_at),
    gameChanges(values, ctx),
    w.gameLink(),
  ]);
}

function gameReminder(
  values: GameReminderValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.spot(values.slot_no, values.slot_role),
    w.gameLink(),
  ]);
}

function nextGameOpen(
  values: NextGameOpenValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.money(values.price_sen),
    w.gameLink(),
  ]);
}

/** The result of building a template's variables. */
export type TemplateBuild =
  | { readonly ok: true; readonly variables: TemplateVariables }
  | { readonly ok: false; readonly error: "values_unreadable" };

function build<T>(
  schema: z.ZodType<T>,
  values: unknown,
  make: (parsed: T) => TemplateVariables,
): TemplateBuild {
  const parsed = schema.safeParse(values);
  return parsed.success
    ? { ok: true, variables: make(parsed.data) }
    : { ok: false, error: "values_unreadable" };
}

/**
 * The numbered Twilio variables for a template (spec 0009, How notices are
 * sent, step 2). Text comes from messages/en.json in the receiver's language,
 * money only from formatMoney(), times in the club's time zone, links from
 * the site address. Pure.
 */
export function templateVariables(
  template: TemplateName,
  values: unknown,
  ctx: TemplateContext,
): TemplateBuild {
  switch (template) {
    case "booking_received":
    case "booking_received_pay":
      return build(bookingReceivedValuesSchema, values, (v) =>
        bookingReceived(template, v, ctx),
      );
    case "booking_moved":
      return build(bookingMovedValuesSchema, values, (v) =>
        bookingMoved(v, ctx),
      );
    case "booking_removed":
    case "game_cancelled":
      return build(gameOnlyValuesSchema, values, (v) => gameOnly(v, ctx));
    case "game_changed":
      return build(gameChangedValuesSchema, values, (v) => gameChanged(v, ctx));
    case "game_reminder":
      return build(gameReminderValuesSchema, values, (v) =>
        gameReminder(v, ctx),
      );
    case "next_game_open":
      return build(nextGameOpenValuesSchema, values, (v) =>
        nextGameOpen(v, ctx),
      );
    case "receipt_approved":
    case "receipt_rejected":
    case "hold_expired":
    case "payment_overdue":
    case "block_warning":
    case "unpaid_reminder":
      // Their variables come with build steps 4 and 5.
      return { ok: false, error: "values_unreadable" };
  }
}
