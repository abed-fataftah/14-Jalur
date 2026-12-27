"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { TimerIcon } from "lucide-react";
import { holdEnded, holdLeft } from "../lib/hold";

type HoldCountdownProps = {
  /**
   * Seconds left by the database clock when the page was read. Key the
   * component by the hold and this value so a new read starts a new count.
   */
  readonly secondsLeft: number;
};

/**
 * "Pay within {time left} or this spot frees" (spec 0008, AC-32). Counts
 * from the server's seconds, never the phone's clock, and the words change
 * once a minute, so a screen reader hears it at most once a minute. At zero
 * the page reads again, and the server says whether the spot was freed.
 */
export function HoldCountdown({ secondsLeft }: HoldCountdownProps) {
  const t = useTranslations("payments.hold");
  const router = useRouter();
  const [passed, setPassed] = useState(0);
  const startedAt = useRef<number | undefined>(undefined);
  const left = holdLeft(secondsLeft, passed);
  const ended = holdEnded(left);

  useEffect(() => {
    // The caller keys this by the hold, so a new read mounts a fresh count.
    startedAt.current = performance.now();
    const timer = setInterval(() => {
      const since = performance.now() - (startedAt.current ?? 0);
      setPassed(Math.floor(since / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (ended) {
      router.refresh();
    }
  }, [ended, router]);

  const time =
    left.hours === 0
      ? t("minutes", { minutes: left.minutes })
      : t("hoursMinutes", { hours: left.hours, minutes: left.minutes });

  return (
    <p className="flex items-center gap-2 font-semibold text-warning">
      <TimerIcon aria-hidden="true" className="size-5 flex-none" />
      <span aria-live="polite" aria-atomic="true">
        {ended ? t("ending") : t("left", { time })}
      </span>
    </p>
  );
}
