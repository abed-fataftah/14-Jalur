import type { LucideIcon } from "lucide-react";
import {
  BanknoteIcon,
  Grid2x2Icon,
  HistoryIcon,
  MessageCircleIcon,
  SquarePlusIcon,
  UserRoundIcon,
} from "lucide-react";

/** Message keys under `shell` for the words on each shell link. */
export type NavLabelKey =
  | "nav.games"
  | "nav.me"
  | "owner.newGame"
  | "owner.payments"
  | "owner.activity"
  | "owner.messages";

export type NavLink = {
  readonly href: string;
  readonly labelKey: NavLabelKey;
  readonly icon: LucideIcon;
  /** The words a count on this link stands for, under `shell`, when it can carry one. */
  readonly countKey?: "owner.failedCount";
};

/** Counts to draw on shell links, by the link's href. A link with none, or 0, shows no count. */
export type NavCounts = Readonly<Record<string, number>>;

/** The two player links, in the top bar from 768 and the bottom tabs under it. */
export const PLAYER_LINKS: readonly NavLink[] = [
  { href: "/", labelKey: "nav.games", icon: Grid2x2Icon },
  { href: "/me", labelKey: "nav.me", icon: UserRoundIcon },
];

/** The five owner links, in the sidebar from 1024 and the top bar under it. */
export const OWNER_LINKS: readonly NavLink[] = [
  { href: "/admin", labelKey: "nav.games", icon: Grid2x2Icon },
  { href: "/admin/games/new", labelKey: "owner.newGame", icon: SquarePlusIcon },
  { href: "/admin/payments", labelKey: "owner.payments", icon: BanknoteIcon },
  { href: "/admin/activity", labelKey: "owner.activity", icon: HistoryIcon },
  {
    href: "/admin/messages",
    labelKey: "owner.messages",
    icon: MessageCircleIcon,
    countKey: "owner.failedCount",
  },
];

/** Which set of shell links to show. A name, so a server component can pick one for a client component. */
export type NavSet = "player" | "owner";

/** The links of a set. */
export function linksFor(set: NavSet): readonly NavLink[] {
  switch (set) {
    case "player":
      return PLAYER_LINKS;
    case "owner":
      return OWNER_LINKS;
  }
}

/** The count drawn on a link, or undefined when there is none to show. Pure. */
export function navCount(
  counts: NavCounts | undefined,
  link: NavLink,
): number | undefined {
  const count = counts?.[link.href];
  return link.countKey === undefined || count === undefined || count <= 0
    ? undefined
    : count;
}

/** A link is current only on an exact path match, so two links are never both current. */
export function isCurrentPath(pathname: string, href: string): boolean {
  return pathname === href;
}
