import type { Caller } from "@/lib/auth/caller";

/**
 * What the app shell needs to know about who is looking. Safe to pass to a
 * client component: it holds no ids and no secrets.
 */
export type Viewer =
  | { readonly kind: "visitor" }
  | { readonly kind: "unfinished" }
  | {
      readonly kind: "player";
      readonly displayName: string;
      readonly canAdmin: boolean;
    };

/** True for the owner and for an active helper who holds at least one live power. Pure. */
export function canOpenAdmin(caller: Caller): boolean {
  if (caller.kind !== "person") {
    return false;
  }
  switch (caller.role) {
    case "owner":
      return true;
    case "helper":
      return caller.status === "active" && caller.powers.length > 0;
    case "player":
      return false;
  }
}

/** Turns a caller into a viewer for the shell. Pure. */
export function toViewer(caller: Caller): Viewer {
  switch (caller.kind) {
    case "visitor":
      return { kind: "visitor" };
    case "unfinished":
      return { kind: "unfinished" };
    case "person":
      return {
        kind: "player",
        displayName: caller.displayName,
        canAdmin: canOpenAdmin(caller),
      };
  }
}
