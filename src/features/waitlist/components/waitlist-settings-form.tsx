"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveWaitlistSettings } from "../actions";
import {
  OFFER_MINUTES,
  RUSH_HOURS,
  waitlistSettingsSchema,
  type WaitlistSettings,
} from "../schemas";

/** A whole number typed in a box, or NaN. Pure. */
function wholeOf(text: string): number {
  return /^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
}

/**
 * The owner's waitlist settings (spec 0010, AC-25), on the payment settings
 * screen after the notices: how long a held spot waits for an answer, and
 * how long before kickoff everyone waiting is told at once.
 */
export function WaitlistSettingsForm({
  initial,
}: {
  readonly initial: WaitlistSettings;
}) {
  const t = useTranslations("waitlist.settings");
  const tAll = useTranslations();
  const router = useRouter();
  const ids = {
    title: useId(),
    minutes: useId(),
    minutesHelp: useId(),
    hours: useId(),
    hoursHelp: useId(),
    error: useId(),
  };
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [minutesText, setMinutesText] = useState(String(initial.offerMinutes));
  const [hoursText, setHoursText] = useState(String(initial.rushHours));
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const parsed = waitlistSettingsSchema.safeParse({
      offerMinutes: wholeOf(minutesText),
      rushHours: wholeOf(hoursText),
    });
    if (!parsed.success) {
      setError(
        t("invalid", {
          minMinutes: OFFER_MINUTES.min,
          maxMinutes: OFFER_MINUTES.max,
          minHours: RUSH_HOURS.min,
          maxHours: RUSH_HOURS.max,
        }),
      );
      return;
    }
    setError(undefined);
    setBusy(true);
    // The request id is kept when the call is lost, so trying again saves once.
    const result = await saveWaitlistSettings({
      requestId,
      settings: parsed.data,
    }).catch(() => undefined);
    setBusy(false);
    if (result?.ok !== true) {
      setError(tAll(result?.messageKey ?? "errors.general"));
      return;
    }
    toast.success(t("saved"));
    setRequestId(crypto.randomUUID());
    router.refresh();
  };

  const invalid = error !== undefined;
  const describedBy = (help: string) =>
    invalid ? `${help} ${ids.error}` : help;

  return (
    <form
      aria-labelledby={ids.title}
      className="flex max-w-xl flex-col gap-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 id={ids.title} className="type-h2">
        {t("title")}
      </h2>
      <p className="text-text-muted type-small">{t("intro")}</p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.minutes} className="type-label">
            {t("offerMinutes")}
          </label>
          <Input
            id={ids.minutes}
            type="number"
            inputMode="numeric"
            min={OFFER_MINUTES.min}
            max={OFFER_MINUTES.max}
            step={1}
            value={minutesText}
            aria-invalid={invalid}
            aria-describedby={describedBy(ids.minutesHelp)}
            onChange={(event) => setMinutesText(event.target.value)}
            className="max-w-40 tabular-nums"
          />
          <p id={ids.minutesHelp} className="text-text-muted type-small">
            {t("offerHelp")}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.hours} className="type-label">
            {t("rushHours")}
          </label>
          <Input
            id={ids.hours}
            type="number"
            inputMode="numeric"
            min={RUSH_HOURS.min}
            max={RUSH_HOURS.max}
            step={1}
            value={hoursText}
            aria-invalid={invalid}
            aria-describedby={describedBy(ids.hoursHelp)}
            onChange={(event) => setHoursText(event.target.value)}
            className="max-w-40 tabular-nums"
          />
          <p id={ids.hoursHelp} className="text-text-muted type-small">
            {t("rushHelp")}
          </p>
        </div>
      </div>
      {error === undefined ? undefined : (
        <p id={ids.error} role="alert" className="text-danger type-small">
          {error}
        </p>
      )}
      <Button
        type="submit"
        className="self-start"
        data-loading={busy ? "" : undefined}
        aria-busy={busy}
      >
        {busy ? t("saving") : t("save")}
      </Button>
    </form>
  );
}
