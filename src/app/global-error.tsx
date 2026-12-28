"use client";

import { useEffect, useTransition } from "react";
import Link from "next/link";
import { LoaderCircleIcon } from "lucide-react";
import text from "./global-error-text.json";
import { logScreenError } from "@/lib/screen-error";
import { HTML_CLASS } from "./fonts";
import "./globals.css";

/**
 * The last resort error screen, shown when the root layout itself fails. It
 * replaces the layout, so it brings its own <html>, fonts and dark theme, and
 * reads its English text directly (there is no language provider here). The
 * text is its own small copy of the support messages, kept equal by a unit
 * test: Next.js loads this screen with every page, so importing the whole
 * message file put every string of the app in the first load of "/" (AC-18).
 * It draws the same error screen as SupportScreen.
 */
export default function GlobalErrorScreen({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const [retrying, startRetry] = useTransition();

  useEffect(() => {
    logScreenError(error);
  }, [error]);

  return (
    <html lang="en" className={HTML_CLASS}>
      <body className="flex min-h-full flex-col">
        <meta name="robots" content="noindex" />
        <title>{text.title}</title>
        <main className="flex flex-1 flex-col justify-center px-5 py-6 md:items-center">
          <div className="flex w-full flex-col items-start gap-3.5 md:max-w-[440px] md:rounded-lg md:border md:border-hairline md:bg-surface-1 md:p-8">
            <div
              aria-hidden="true"
              className="flex h-[86px] w-16 items-center justify-center rounded-sm border-2 border-dashed border-(--j-kit-white) bg-(--j-spot-chip) text-[26px] font-semibold"
            >
              {text.mark}
            </div>
            <h1 className="type-title">{text.title}</h1>
            <p className="text-text-muted">{text.body}</p>
            <button
              type="button"
              aria-busy={retrying || undefined}
              onClick={() => startRetry(retry)}
              className="mt-1.5 inline-flex h-12 w-full items-center justify-center gap-2 rounded-md bg-action px-5 type-button text-(--j-on-action) hover:bg-action-hover"
            >
              {retrying ? (
                <LoaderCircleIcon
                  aria-hidden="true"
                  className="size-5 animate-spin"
                />
              ) : undefined}
              {text.retry}
            </button>
            <Link
              href="/"
              className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-highlight"
            >
              {text.seeAllGames}
            </Link>
          </div>
        </main>
      </body>
    </html>
  );
}
