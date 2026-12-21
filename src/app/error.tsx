"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";

/** The error screen for any page that fails to show. */
export default function ErrorScreen({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("errorScreen");

  useEffect(() => {
    console.error(
      JSON.stringify({
        level: "error",
        event: "screen.error",
        digest: error.digest ?? null,
      }),
    );
  }, [error]);

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-4 px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
      <p className="text-foreground/70">{t("body")}</p>
      <div>
        <button
          type="button"
          onClick={reset}
          className="min-h-11 rounded-md bg-foreground px-5 py-2 font-medium text-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
        >
          {t("retry")}
        </button>
      </div>
    </main>
  );
}
