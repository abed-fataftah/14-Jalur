"use client";

import { useEffect, useRef, useTransition } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { TextLink } from "@/components/text-link";
import { Button, buttonVariants } from "@/components/ui/button";
import type { Viewer } from "@/lib/auth/viewer";
import { trackEvent, type TrackEventName } from "@/lib/track";

export type SupportKind = "notFound" | "error" | "noAccess";

const EVENTS: Readonly<Record<SupportKind, TrackEventName>> = {
  notFound: "not_found_seen",
  error: "error_seen",
  noAccess: "no_access_seen",
};

type SupportScreenProps = {
  readonly kind: SupportKind;
  /** Who is looking. The no access screen offers a different sign in link to each. */
  readonly viewer: Viewer | undefined;
  /** Given only on the error screen: fetches the page again. */
  readonly onRetry: (() => void) | undefined;
};

/**
 * Not found, error and no access (pages/support.md): what happened in plain
 * words and one way forward. Focus moves to the title when it shows, so a
 * screen reader reads it first.
 */
export function SupportScreen({ kind, viewer, onRetry }: SupportScreenProps) {
  const t = useTranslations("support");
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [retrying, startRetry] = useTransition();

  useEffect(() => {
    titleRef.current?.focus();
    trackEvent(EVENTS[kind]);
  }, [kind]);

  const seeAllGames = (
    <Link href="/" className={cn(buttonVariants(), "w-full")}>
      {t("seeAllGames")}
    </Link>
  );

  return (
    <div className="flex flex-1 flex-col justify-center px-1 py-6 md:items-center md:px-0 md:py-12">
      <div className="flex w-full flex-col items-start gap-3.5 md:max-w-[440px] md:rounded-lg md:border md:border-hairline md:bg-surface-1 md:p-8">
        <div
          aria-hidden="true"
          className="flex h-[86px] w-16 items-center justify-center rounded-sm border-2 border-dashed border-(--j-kit-white) bg-(--j-spot-chip) text-[26px] font-semibold text-text"
        >
          {t("mark")}
        </div>
        <h1 ref={titleRef} tabIndex={-1} className="type-title text-balance">
          {t(`${kind}.title`)}
        </h1>
        <p className="text-text-muted">{t(`${kind}.body`)}</p>
        <div className="mt-1.5 flex w-full flex-col items-start gap-1">
          {kind === "error" ? (
            <>
              <Button
                className="w-full"
                loading={retrying}
                onClick={() => {
                  if (onRetry !== undefined) {
                    startRetry(onRetry);
                  }
                }}
              >
                {t("error.retry")}
              </Button>
              <TextLink href="/">{t("seeAllGames")}</TextLink>
            </>
          ) : (
            seeAllGames
          )}
          {kind === "noAccess" ? (
            <TextLink href="/sign-in">
              {viewer?.kind === "player"
                ? t("noAccess.otherNumber")
                : t("noAccess.signIn")}
            </TextLink>
          ) : undefined}
        </div>
      </div>
    </div>
  );
}
