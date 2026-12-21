"use client";

import messages from "../../messages/en.json";
import "./globals.css";

/**
 * The last resort error screen, shown when the root layout itself fails.
 * It replaces the layout, so it cannot use the language provider and reads
 * the English messages directly.
 */
export default function GlobalErrorScreen({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = messages.errorScreen;

  return (
    <html lang="en">
      <body>
        <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col justify-center gap-4 px-6 py-16">
          <h1 className="text-2xl font-semibold tracking-tight">{t.title}</h1>
          <p>{t.body}</p>
          <div>
            <button
              type="button"
              onClick={reset}
              className="min-h-11 rounded-md bg-foreground px-5 py-2 font-medium text-background"
            >
              {t.retry}
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
