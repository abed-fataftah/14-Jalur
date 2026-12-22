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

type PlayerMenuProps = {
  readonly displayName: string | undefined;
  readonly canAdmin: boolean;
  readonly look: "player" | "owner";
};

/**
 * The signed in player's account menu: a round button with their first letter.
 * Its own client file, so a visitor's page never loads the menu code.
 */
export function PlayerMenu({ displayName, canAdmin, look }: PlayerMenuProps) {
  const t = useTranslations("shell");
  const initial = displayName?.trim().charAt(0).toLocaleUpperCase();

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
          {canAdmin && look === "player" ? (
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
