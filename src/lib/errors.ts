import { logger } from "@/lib/logger";

/**
 * The one list of named errors. A database function reports a business error
 * with errcode P0001 and the error name as its message (for example
 * "spot_taken"). Each name maps to a message key in messages/en.json.
 * Each feature adds its own names here.
 */
export const ERROR_MESSAGE_KEYS = {
  not_signed_in: "errors.not_signed_in",
  not_allowed: "errors.not_allowed",
  request_id_missing: "errors.general",
  request_id_reused: "errors.general",
  invalid_input: "errors.invalid_input",
} as const;

export type ErrorName = keyof typeof ERROR_MESSAGE_KEYS;
export type ErrorMessageKey =
  (typeof ERROR_MESSAGE_KEYS)[ErrorName] | "errors.general";

export const GENERAL_ERROR_KEY = "errors.general" as const;

/** What every Server Action returns. A screen shows success only after ok is true. */
export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: ErrorName | "unknown"; messageKey: ErrorMessageKey };

export function ok<T>(data: T): ActionResult<T> {
  return { ok: true, data };
}

export function fail(error: ErrorName): ActionResult<never> {
  return { ok: false, error, messageKey: ERROR_MESSAGE_KEYS[error] };
}

function isErrorName(value: string): value is ErrorName {
  return Object.hasOwn(ERROR_MESSAGE_KEYS, value);
}

type DatabaseErrorLike = { code?: string | null; message?: string | null };

/**
 * Turns an error from a database call into a result the screen can show.
 * An error that is not on the list shows the general message and is logged.
 */
export function failFromDatabase(
  error: DatabaseErrorLike,
  action: string,
): ActionResult<never> {
  const name = error.message ?? "";
  if (error.code === "P0001" && isErrorName(name)) {
    return fail(name);
  }
  logger.error("action.unlisted_error", {
    action,
    code: error.code ?? null,
    message: name,
  });
  return { ok: false, error: "unknown", messageKey: GENERAL_ERROR_KEY };
}
