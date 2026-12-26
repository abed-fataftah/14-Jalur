import type { Caller, PersonCaller, Power } from "@/lib/auth/caller";
import { signInPath } from "@/lib/auth/safe-next";
import { canOpenAdmin } from "@/lib/auth/viewer";

export type AdminGate =
  | { readonly kind: "open"; readonly caller: PersonCaller }
  | { readonly kind: "signIn"; readonly to: string }
  | { readonly kind: "noAccess" };

/** True for an active owner, and for an active helper holding this power live. Pure. */
export function holdsPower(caller: PersonCaller, power: Power): boolean {
  if (caller.status !== "active") {
    return false;
  }
  return (
    caller.role === "owner" ||
    (caller.role === "helper" && caller.powers.includes(power))
  );
}

/**
 * Who may open an admin page (spec 0004, AC-14). A visitor or an unfinished
 * person signs in and comes back to `path`. Without a power, the page opens
 * for the owner and for active helpers with any live power; with one or
 * more, for the owner and helpers holding any of them. Everyone else sees
 * "Owners only". Pure. The database checks again on every write.
 */
export function adminGate(
  caller: Caller,
  path: string,
  power?: Power | readonly Power[],
): AdminGate {
  if (caller.kind !== "person") {
    return { kind: "signIn", to: signInPath(path) };
  }
  const powers: readonly Power[] =
    power === undefined ? [] : typeof power === "string" ? [power] : power;
  const allowed =
    powers.length === 0
      ? canOpenAdmin(caller)
      : powers.some((one) => holdsPower(caller, one));
  return allowed ? { kind: "open", caller } : { kind: "noAccess" };
}

/** Only the owner changes roles, powers and phones, and undoes merges. Pure. */
export function isOwner(caller: Caller): boolean {
  return (
    caller.kind === "person" &&
    caller.role === "owner" &&
    caller.status === "active"
  );
}
