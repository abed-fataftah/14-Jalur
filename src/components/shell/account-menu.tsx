"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { UserRoundIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Viewer } from "@/lib/auth/viewer";

type AccountMenuProps = {
  readonly viewer: Viewer;
  readonly look: "player" | "owner";
};

/**
 * The right end of the top bar. A visitor gets a Sign in link. A player gets a
 * round button with their first letter that opens the account menu.
 */
export function AccountMenu({ viewer, look }: AccountMenuProps) {
  const t = useTranslations("shell");

  if (viewer.kind === "visitor") {
    return (
      <Link
        href="/sign-in"
        className="inline-flex h-11 items-center rounded-md border border-edge bg-surface-2 px-4 text-text transition-colors duration-(--dur-fast-2) ease-(--ease-standard) type-label hover:border-text-muted"
      >
        {t("nav.signIn")}
      </Link>
    );
  }

  const initial = viewer.displayName?.trim().charAt(0).toLocaleUpperCase();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("account.label")}
        className="inline-flex size-11 items-center justify-center rounded-full border border-edge bg-surface-2 text-[15px] font-semibold text-text transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:border-text-muted"
      >
        {initial ?? <UserRoundIcon aria-hidden="true" className="size-5" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuItem render={<Link href="/me" />}>
            {t("nav.me")}
          </DropdownMenuItem>
          {viewer.canAdmin && look === "player" ? (
            <DropdownMenuItem render={<Link href="/admin" />}>
              {t("account.ownerPages")}
            </DropdownMenuItem>
          ) : undefined}
          {look === "owner" ? (
            // From 1024 this link sits in the top bar instead.
            <DropdownMenuItem render={<Link href="/" />} className="lg:hidden">
              {t("owner.viewAsPlayer")}
            </DropdownMenuItem>
          ) : undefined}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
