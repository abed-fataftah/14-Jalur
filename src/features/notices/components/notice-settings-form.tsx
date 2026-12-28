"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveNoticeSettings } from "../actions";
import {
  CHASE_EVERY_DAYS,
  GAME_REMINDER_HOURS,
  noticeSettingsSchema,
  type NoticeSettings,
} from "../schemas";

/** A whole number typed in a box, or NaN. Pure. */
function wholeOf(text: string): number {
  return /^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
}

/**
 * The owner's notice settings (spec 0009, AC-23), on the payment settings
 * screen beside the pay limits: hours before kickoff for the game reminder,
 * how often a payment reminder repeats, and the quiet hours. Saved together,
 * recorded in the activity record. Times are the club's clock.
 */
export function NoticeSettingsForm({
  initial,
}: {
  readonly initial: NoticeSettings;
}) {
  const t = useTranslations("notices.settings");
  const tAll = useTranslations();
  const router = useRouter();
  const ids = {
    title: useId(),
    hours: useId(),
    days: useId(),
    start: useId(),
    end: useId(),
    quietHelp: useId(),
    error: useId(),
  };
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [hoursText, setHoursText] = useState(String(initial.gameReminderHours));
  const [daysText, setDaysText] = useState(String(initial.chaseEveryDays));
  const [quietStart, setQuietStart] = useState(initial.quietStart);
  const [quietEnd, setQuietEnd] = useState(initial.quietEnd);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const parsed = noticeSettingsSchema.safeParse({
      gameReminderHours: wholeOf(hoursText),
      chaseEveryDays: wholeOf(daysText),
      quietStart,
      quietEnd,
    });
    if (!parsed.success) {
      setError(t("invalid"));
      return;
    }
    setError(undefined);
    setBusy(true);
    // A lost connection rejects the call instead of answering. The request
    // id is kept, so trying again saves once.
    const result = await saveNoticeSettings({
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
  const describedBy = (help?: string) =>
    [help, invalid ? ids.error : undefined].filter(Boolean).join(" ") ||
    undefined;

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
          <label htmlFor={ids.hours} className="type-label">
            {t("reminderHours")}
          </label>
          <Input
            id={ids.hours}
            type="number"
            inputMode="numeric"
            min={GAME_REMINDER_HOURS.min}
            max={GAME_REMINDER_HOURS.max}
            step={1}
            value={hoursText}
            aria-invalid={invalid}
            aria-describedby={describedBy()}
            onChange={(event) => setHoursText(event.target.value)}
            className="max-w-40 tabular-nums"
          />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.days} className="type-label">
            {t("chaseDays")}
          </label>
          <Input
            id={ids.days}
            type="number"
            inputMode="numeric"
            min={CHASE_EVERY_DAYS.min}
            max={CHASE_EVERY_DAYS.max}
            step={1}
            value={daysText}
            aria-invalid={invalid}
            aria-describedby={describedBy()}
            onChange={(event) => setDaysText(event.target.value)}
            className="max-w-40 tabular-nums"
          />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.start} className="type-label">
            {t("quietStart")}
          </label>
          <Input
            id={ids.start}
            type="time"
            step={60}
            value={quietStart}
            aria-invalid={invalid}
            aria-describedby={describedBy(ids.quietHelp)}
            onChange={(event) => setQuietStart(event.target.value)}
            className="max-w-40 tabular-nums"
          />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.end} className="type-label">
            {t("quietEnd")}
          </label>
          <Input
            id={ids.end}
            type="time"
            step={60}
            value={quietEnd}
            aria-invalid={invalid}
            aria-describedby={describedBy(ids.quietHelp)}
            onChange={(event) => setQuietEnd(event.target.value)}
            className="max-w-40 tabular-nums"
          />
        </div>
      </div>
      <p id={ids.quietHelp} className="text-text-muted type-small">
        {t("quietHelp")}
      </p>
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
