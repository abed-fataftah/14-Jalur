import type { Caller } from "@/lib/auth/caller";

/**
 * What the app shell needs to know about who is looking. Safe to pass to a
 * client component: it holds no ids and no secrets.
 */
export type Viewer =
  | { readonly kind: "visitor" }
  | {
      readonly kind: "player";
      readonly displayName: string | undefined;
      readonly canAdmin: boolean;
    };

/**
 * Turns a caller into a viewer for the shell. Pure. Until feature 5 adds the
 * person record, a signed in person has no display name and cannot admin.
 */
export function toViewer(caller: Caller): Viewer {
  switch (caller.kind) {
    case "visitor":
      return { kind: "visitor" };
    case "person":
      return { kind: "player", displayName: undefined, canAdmin: false };
  }
}
