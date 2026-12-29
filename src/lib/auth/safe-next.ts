/** Where a caller lands when `next` is missing or not safe. */
export const HOME_PATH = "/";

// Any control character, including tab and line breaks.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

/**
 * The return path after sign in, made safe against open redirects. The value
 * is decoded once and kept only when it is a path on this site: it starts
 * with one "/", not "//" or "/\", and holds no control character. Anything
 * else gives "/". Pure.
 */
export function safeNext(raw: string | undefined): string {
  if (raw === undefined || raw === "") {
    return HOME_PATH;
  }

  const decoded = decodeOnce(raw);
  if (decoded === undefined) {
    return HOME_PATH;
  }

  const isSitePath =
    decoded.startsWith("/") &&
    !decoded.startsWith("//") &&
    !decoded.startsWith("/\\") &&
    !CONTROL_CHARACTER.test(decoded);

  return isSitePath ? decoded : HOME_PATH;
}

function decodeOnce(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

/** The sign in address that brings the caller back to `path` afterwards. Pure. */
export function signInPath(path: string): string {
  return `/sign-in?next=${encodeURIComponent(path)}`;
}

/**
 * The return path with the picked spot passed on untouched for the game page
 * (feature 7 reads it). Only a whole number is passed on. Pure.
 */
export function withSpot(next: string, spot: string | undefined): string {
  return spot === undefined || !/^[1-9][0-9]{0,3}$/.test(spot)
    ? next
    : withQuery(next, `spot=${spot}`);
}

/**
 * The return path that joins the waitlist once back on the game page (spec
 * 0010, AC-3). Pure.
 */
export function withWait(next: string): string {
  return withQuery(next, "wait=1");
}

function withQuery(next: string, pair: string): string {
  const [path, hash] = next.split("#", 2);
  const separator = path?.includes("?") ? "&" : "?";
  return `${path ?? ""}${separator}${pair}${hash === undefined ? "" : `#${hash}`}`;
}
