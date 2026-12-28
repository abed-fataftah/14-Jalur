import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json" with { type: "json" };
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import {
  bookingReceivedValuesSchema,
  type BookingReceivedValues,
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
};

function translator(locale: string) {
  // English is the only language in this slice (design.md, Languages).
  void locale;
  return createTranslator({ locale: "en", messages, namespace: "notify" });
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
  const t = translator(ctx.locale);
  const tRole = createTranslator({ locale: "en", messages, namespace: "role" });
  const words = dateWords(values.starts_at, ctx.timeZone, ctx.locale);
  const who = values.about_name ?? t("whoSelf");
  const when = t("when", {
    weekday: words.weekdayShort,
    day: words.day,
    month: words.monthShort,
    time: words.time,
  });
  const spot =
    values.slot_role === "any"
      ? t("spotAny", { slot: values.slot_no })
      : t("spot", { slot: values.slot_no, role: tRole(values.slot_role) });
  const price = formatMoney(values.price_sen, ctx.currency, ctx.locale);

  if (template === "booking_received") {
    const gamePath = ctx.gameId === undefined ? "/notices" : `/g/${ctx.gameId}`;
    return numbered([
      who,
      when,
      values.field_name,
      spot,
      price,
      siteLink(ctx.siteUrl, gamePath),
    ]);
  }

  const payNote =
    values.hold_until === null
      ? t("payLater")
      : t("payBy", {
          time: dateWords(values.hold_until, ctx.timeZone, ctx.locale).time,
        });
  const payPath =
    ctx.bookingId === undefined ? "/pay" : `/pay?booking=${ctx.bookingId}`;
  return numbered([
    who,
    when,
    values.field_name,
    spot,
    price,
    payNote,
    siteLink(ctx.siteUrl, payPath),
  ]);
}

/** The result of building a template's variables. */
export type TemplateBuild =
  | { readonly ok: true; readonly variables: TemplateVariables }
  | { readonly ok: false; readonly error: "values_unreadable" };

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
    case "booking_received_pay": {
      const parsed = bookingReceivedValuesSchema.safeParse(values);
      return parsed.success
        ? { ok: true, variables: bookingReceived(template, parsed.data, ctx) }
        : { ok: false, error: "values_unreadable" };
    }
    case "booking_moved":
    case "booking_removed":
    case "game_changed":
    case "game_cancelled":
    case "game_reminder":
    case "next_game_open":
    case "receipt_approved":
    case "receipt_rejected":
    case "hold_expired":
    case "payment_overdue":
    case "block_warning":
    case "unpaid_reminder":
      // Their variables come with build steps 3 to 5.
      return { ok: false, error: "values_unreadable" };
  }
}
