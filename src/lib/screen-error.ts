/**
 * Logs a screen error as one structured line with its digest. Never the
 * message: it may hold data. Works in the browser, where error screens run.
 */
export function logScreenError(error: unknown): void {
  const digest =
    error instanceof Error &&
    "digest" in error &&
    typeof error.digest === "string"
      ? error.digest
      : null;
  console.error(
    JSON.stringify({ level: "error", event: "screen.error", digest }),
  );
}
