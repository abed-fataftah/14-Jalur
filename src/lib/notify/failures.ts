import type { FailureReason } from "./kinds";

/** What a failed send means: why, and whether trying again can help. */
export type NoticeFailure = {
  readonly reason: FailureReason;
  readonly permanent: boolean;
};

/**
 * Twilio error codes by reason (spec 0009, Failure reasons). Codes not
 * listed are unknown and tried again.
 */
const PERMANENT_CODES: Readonly<Record<number, FailureReason>> = {
  21211: "invalid_number",
  21614: "invalid_number",
  63003: "not_on_whatsapp",
  63024: "not_on_whatsapp",
  63049: "blocked_by_user",
  63032: "blocked_by_user",
  63016: "template_rejected",
  63027: "template_rejected",
  21408: "outside_allowed_countries",
  21612: "outside_allowed_countries",
};

/** Twilio busy, rate limited or down: try again later. */
const TEMPORARY_CODES: ReadonlySet<number> = new Set([
  20429, 20500, 20503, 63018,
]);

function codeOf(error: unknown): number | undefined {
  if (typeof error === "number") {
    return error;
  }
  if (typeof error === "string") {
    const parsed = Number.parseInt(error, 10);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    return codeOf((error as { readonly code: unknown }).code);
  }
  return undefined;
}

function isNetworkError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const code = "code" in error ? (error as { code: unknown }).code : undefined;
  const name = error instanceof Error ? error.name : "";
  return (
    name === "AbortError" ||
    name === "TimeoutError" ||
    code === "ECONNRESET" ||
    code === "ECONNREFUSED" ||
    code === "ETIMEDOUT" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN"
  );
}

/**
 * Maps a Twilio send error, or a status report's ErrorCode, to a reason.
 * Takes the thrown error, or the code as a number or text. Pure.
 */
export function toNoticeFailure(error: unknown): NoticeFailure {
  const code = codeOf(error);
  if (code !== undefined) {
    const permanent = PERMANENT_CODES[code];
    if (permanent !== undefined) {
      return { reason: permanent, permanent: true };
    }
    if (TEMPORARY_CODES.has(code)) {
      return { reason: "twilio_unavailable", permanent: false };
    }
  }
  if (isNetworkError(error)) {
    return { reason: "twilio_unavailable", permanent: false };
  }
  return { reason: "unknown", permanent: false };
}
