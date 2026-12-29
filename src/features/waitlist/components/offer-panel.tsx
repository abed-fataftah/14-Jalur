"use client";

import { useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { TimerIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { holdEnded, holdLeft } from "@/features/payments/lib/hold";

type OfferPanelProps = {
  /** The spot in words, like "Spot 3 · Defender". */
  readonly spot: string;
  readonly price: string;
  /** When the offer ends, in club time. */
  readonly until: string;
  /**
   * Seconds left by the database clock when the page was read. Key the
   * panel by the offer and this value so a new read starts a new count.
   */
  readonly secondsLeft: number;
  readonly busy: boolean;
  readonly onTake: () => void;
  readonly onPass: () => void;
};

/**
 * "A spot is free for you" (spec 0010, AC-27): the held spot, its price,
 * until when, and the time left, counted from the server's seconds and
 * never the phone's clock. At zero the page reads again. Take the spot
 * books it; No thanks passes it on.
 */
export function OfferPanel({
  spot,
  price,
  until,
  secondsLeft,
  busy,
  onTake,
  onPass,
}: OfferPanelProps) {
  const t = useTranslations("waitlist.offer");
  const tTime = useTranslations("payments.hold");
  const router = useRouter();
  const titleId = useId();
  const [passed, setPassed] = useState(0);
  const left = holdLeft(secondsLeft, passed);
  const ended = holdEnded(left);

  useEffect(() => {
    const startedAt = performance.now();
    const timer = setInterval(
      () => setPassed(Math.floor((performance.now() - startedAt) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (ended) {
      router.refresh();
    }
  }, [ended, router]);

  const time =
    left.hours === 0
      ? tTime("minutes", { minutes: left.minutes })
      : tTime("hoursMinutes", { hours: left.hours, minutes: left.minutes });

  return (
    <section
      aria-labelledby={titleId}
      data-testid="offer-panel"
      className="flex flex-col gap-3 rounded-lg border border-highlight bg-surface-1 p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 id={titleId} className="type-h3">
          {t("title")}
        </h2>
        <p className="tabular-nums">{t("spot", { spot, price })}</p>
        <p className="flex items-center gap-2 font-semibold text-highlight tabular-nums type-small">
          <TimerIcon aria-hidden="true" className="size-4 flex-none" />
          <span>{ended ? t("ending") : t("until", { until, time })}</span>
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button type="button" disabled={busy} onClick={onTake}>
          {t("take")}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={onPass}
        >
          {t("pass")}
        </Button>
      </div>
    </section>
  );
}
