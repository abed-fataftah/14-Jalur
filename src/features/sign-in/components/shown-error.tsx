"use client";

import { useTranslations } from "next-intl";
import type { ErrorMessageKey } from "@/lib/errors";
import { formatWait } from "../wait";

/** An error as a step shows it: its message key and, for waits, the seconds. */
export type ShownError = {
  readonly key: ErrorMessageKey;
  readonly waitSeconds?: number;
};

type ErrorLineProps = {
  readonly id: string;
  readonly error: ShownError | undefined;
};

/**
 * The message under a field. It is always in the page, so the polite live
 * region announces a new message, and the field points at it with
 * aria-describedby.
 */
export function ErrorLine({ id, error }: ErrorLineProps) {
  const t = useTranslations();

  return (
    <p id={id} aria-live="polite" className="text-danger type-small">
      {error === undefined
        ? ""
        : t(error.key, { time: formatWait(error.waitSeconds ?? 0) })}
    </p>
  );
}
