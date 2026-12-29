import { z } from "zod";
import { CANCEL_HOURS } from "@/features/cancellations/schemas";
import { ringgitToSen } from "@/lib/money";
import { parseFormation } from "@/lib/pitch/formations";

/** The formats the club plays, as players per side (AC-1). */
export const PLAYERS_PER_SIDE = [5, 6, 7, 8, 9, 11] as const;
/** Game lengths in minutes (AC-1). */
export const LENGTHS = [60, 90, 120] as const;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const START = /^(0[6-9]|1\d|2[0-3]):(00|15|30|45)$/;
const MAP_URL = /^https:\/\/\S+$/;

/** Keeper spots open to everyone this many hours before kickoff (spec 0006, AC-4). */
export const KEEPER_HOURS = { min: 0, max: 72, fallback: 24 } as const;

/** When a booking is paid: after the game, or up front within a hold (spec 0008, AC-30). */
export const PAYMENT_TIMINGS = ["later", "first"] as const;
export type PaymentTiming = (typeof PAYMENT_TIMINGS)[number];

/** How long a pay first booking is held before the spot frees, in minutes (AC-30). */
export const HOLD_MINUTES = [30, 60, 120, 1440] as const;
export const DEFAULT_HOLD_MINUTES = 60;

/** The form fields an error can be shown under. */
export type GameFormField =
  | "name"
  | "fieldId"
  | "localDate"
  | "localStart"
  | "durationMinutes"
  | "playersPerSide"
  | "formation"
  | "playerLimit"
  | "price"
  | "fieldCost"
  | "keepersOpenHours"
  | "holdMinutes"
  | "cancelHours";

/** A message key under one field, with the values it needs. */
export type FieldError = {
  readonly key:
    | "gameForm.err.required"
    | "gameForm.err.startStep"
    | "gameForm.err.maxMoney"
    | "gameForm.err.spotRange"
    | "gameForm.err.nameLong"
    | "gameForm.err.keeperHours"
    | "gameForm.err.cancelHours"
    | "gameForm.err.past"
    | "gameForm.err.spotsLow"
    | "errors.invalid_formation"
    | "errors.invalid_spot_count"
    | "errors.field_not_found"
    | "errors.format_locked"
    | "errors.game_started"
    | "errors.invalid_input";
  readonly values?: Readonly<Record<string, number>>;
};

export type GameFormErrors = Partial<Record<GameFormField, FieldError>>;

function isRealDate(value: string): boolean {
  if (!DATE.test(value)) {
    return false;
  }
  const moment = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(moment.getTime()) &&
    moment.toISOString().slice(0, 10) === value
  );
}

/** The game form as typed: money as ringgit text, empty text for "not set". */
export const gameFormSchema = z
  .object({
    name: z.string(),
    fieldId: z.string(),
    localDate: z.string(),
    localStart: z.string(),
    durationMinutes: z.number(),
    playersPerSide: z.number(),
    formation: z.string(),
    playerLimit: z.number(),
    price: z.string(),
    fieldCost: z.string(),
    positionsMatter: z.boolean(),
    /** Hours before kickoff when keeper spots open to everyone (spec 0006, AC-4). */
    keepersOpenHours: z.number(),
    repeatWeekly: z.boolean(),
    /** Pay later (the default) or pay first with a hold (spec 0008, AC-30). */
    paymentTiming: z.enum(PAYMENT_TIMINGS),
    /** The hold length; kept while pay later is chosen, sent only for pay first. */
    holdMinutes: z.number(),
    /** Hours before kickoff when free leaving ends (spec 0011, AC-1). */
    cancelHours: z.number(),
  })
  .superRefine((form, ctx) => {
    const issue = (
      path: GameFormField,
      key: FieldError["key"],
      values?: Record<string, number>,
    ) =>
      ctx.addIssue({
        code: "custom",
        path: [path],
        message: key,
        params: values,
      });

    if (form.name.trim().length > 60) {
      issue("name", "gameForm.err.nameLong");
    }
    if (!z.uuid().safeParse(form.fieldId).success) {
      issue("fieldId", "gameForm.err.required");
    }
    if (form.localDate === "") {
      issue("localDate", "gameForm.err.required");
    } else if (!isRealDate(form.localDate)) {
      issue("localDate", "errors.invalid_input");
    }
    if (form.localStart === "") {
      issue("localStart", "gameForm.err.required");
    } else if (!START.test(form.localStart)) {
      issue("localStart", "gameForm.err.startStep");
    }
    if (!LENGTHS.some((length) => length === form.durationMinutes)) {
      issue("durationMinutes", "errors.invalid_input");
    }
    const perSide = PLAYERS_PER_SIDE.find(
      (count) => count === form.playersPerSide,
    );
    if (perSide === undefined) {
      issue("playersPerSide", "errors.invalid_input");
    } else {
      if (!parseFormation(form.formation, perSide).ok) {
        issue("formation", "errors.invalid_formation");
      }
      if (
        !Number.isInteger(form.playerLimit) ||
        form.playerLimit < 2 * perSide ||
        form.playerLimit > 3 * perSide
      ) {
        issue("playerLimit", "gameForm.err.spotRange", {
          min: 2 * perSide,
          max: 3 * perSide,
        });
      }
    }
    if (form.price.trim() === "") {
      issue("price", "gameForm.err.required");
    } else if (!ringgitToSen(form.price).ok) {
      issue("price", "gameForm.err.maxMoney");
    }
    if (form.fieldCost.trim() !== "" && !ringgitToSen(form.fieldCost).ok) {
      issue("fieldCost", "gameForm.err.maxMoney");
    }
    // Kept while positions matter is off, so it is checked then too.
    if (
      !Number.isInteger(form.keepersOpenHours) ||
      form.keepersOpenHours < KEEPER_HOURS.min ||
      form.keepersOpenHours > KEEPER_HOURS.max
    ) {
      issue("keepersOpenHours", "gameForm.err.keeperHours", {
        min: KEEPER_HOURS.min,
        max: KEEPER_HOURS.max,
      });
    }
    if (!HOLD_MINUTES.some((minutes) => minutes === form.holdMinutes)) {
      issue("holdMinutes", "errors.invalid_input");
    }
    if (
      !Number.isInteger(form.cancelHours) ||
      form.cancelHours < CANCEL_HOURS.min ||
      form.cancelHours > CANCEL_HOURS.max
    ) {
      issue("cancelHours", "gameForm.err.cancelHours", {
        min: CANCEL_HOURS.min,
        max: CANCEL_HOURS.max,
      });
    }
  });

export type GameFormValues = z.infer<typeof gameFormSchema>;

/** A checked game, in the units the database takes. */
export type GameDetails = {
  readonly name: string | undefined;
  readonly fieldId: string;
  readonly localDate: string;
  readonly localStart: string;
  readonly durationMinutes: number;
  readonly playersPerSide: number;
  readonly formation: string;
  readonly playerLimit: number;
  readonly priceSen: number;
  readonly fieldCostSen: number | undefined;
  readonly positionsMatter: boolean;
  readonly keepersOpenHours: number;
  readonly repeatWeekly: boolean;
  readonly paymentTiming: PaymentTiming;
  /** Set exactly when paymentTiming is "first". */
  readonly holdMinutes: number | undefined;
  readonly cancelHours: number;
};

export type GameFormCheck =
  | { readonly ok: true; readonly details: GameDetails }
  | { readonly ok: false; readonly errors: GameFormErrors };

const FIELDS: readonly GameFormField[] = [
  "name",
  "fieldId",
  "localDate",
  "localStart",
  "durationMinutes",
  "playersPerSide",
  "formation",
  "playerLimit",
  "price",
  "fieldCost",
  "keepersOpenHours",
  "holdMinutes",
  "cancelHours",
];

function asField(value: unknown): GameFormField | undefined {
  return FIELDS.find((field) => field === value);
}

function asKey(value: string): FieldError["key"] {
  return value.startsWith("gameForm.err.") || value.startsWith("errors.")
    ? (value as FieldError["key"])
    : "errors.invalid_input";
}

/**
 * Checks the game form with Zod and turns it into database units: ringgit
 * text to whole sen, an empty name or field cost to "not set". The same
 * check runs in the form (to show errors under each field) and in the
 * Server Action. Postgres checks every rule again. Pure.
 */
export function checkGameForm(input: unknown): GameFormCheck {
  const parsed = gameFormSchema.safeParse(input);
  if (!parsed.success) {
    const errors = parsed.error.issues.reduce<GameFormErrors>(
      (found, issue) => {
        const field = asField(issue.path[0]) ?? "name";
        if (found[field] !== undefined) {
          return found;
        }
        const params =
          "params" in issue && typeof issue.params === "object"
            ? (issue.params as Record<string, number> | undefined)
            : undefined;
        return {
          ...found,
          [field]:
            params === undefined
              ? { key: asKey(issue.message) }
              : { key: asKey(issue.message), values: params },
        };
      },
      {},
    );
    return { ok: false, errors };
  }

  const form = parsed.data;
  const price = ringgitToSen(form.price);
  const fieldCost =
    form.fieldCost.trim() === "" ? undefined : ringgitToSen(form.fieldCost);
  const name = form.name.trim();
  return {
    ok: true,
    details: {
      name: name === "" ? undefined : name,
      fieldId: form.fieldId,
      localDate: form.localDate,
      localStart: form.localStart,
      durationMinutes: form.durationMinutes,
      playersPerSide: form.playersPerSide,
      formation: form.formation,
      playerLimit: form.playerLimit,
      priceSen: price.ok ? price.sen : 0,
      fieldCostSen: fieldCost?.ok === true ? fieldCost.sen : undefined,
      positionsMatter: form.positionsMatter,
      keepersOpenHours: form.keepersOpenHours,
      repeatWeekly: form.repeatWeekly,
      paymentTiming: form.paymentTiming,
      holdMinutes:
        form.paymentTiming === "first" ? form.holdMinutes : undefined,
      cancelHours: form.cancelHours,
    },
  };
}

/** The order errors are focused in: the form's order, top to bottom. */
export const FORM_ORDER: readonly GameFormField[] = FIELDS;

export const createGameSchema = z.object({
  requestId: z.uuid(),
  form: z.unknown(),
});

export const updateGameSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  expectedVersion: z.number().int().min(1),
  applyTo: z.enum(["this", "series"]),
  form: z.unknown(),
  // Spec 0011 AC-18: the new price for everyone booked, not only new bookings.
  repriceBooked: z.boolean().optional(),
  // Spec 0011 AC-20: the last to book, as the fewer spots dialog named them.
  moveBookingIds: z.array(z.uuid()).max(200).optional(),
});

export const cancelGameSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  stopSeries: z.boolean(),
});

export const stopSeriesSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
});

export const addFieldSchema = z.object({
  requestId: z.uuid(),
  name: z.string().trim().min(1).max(60),
  address: z.string().trim().max(200),
  mapUrl: z
    .string()
    .trim()
    .max(2000)
    .refine((value) => value === "" || MAP_URL.test(value)),
});

/** A game id from an address, checked before any read (AC-13). */
export const gameIdSchema = z.uuid();

export type CreateGameInput = z.infer<typeof createGameSchema>;
export type UpdateGameInput = z.infer<typeof updateGameSchema>;
export type CancelGameInput = z.infer<typeof cancelGameSchema>;
export type StopSeriesInput = z.infer<typeof stopSeriesSchema>;
export type AddFieldInput = z.infer<typeof addFieldSchema>;
