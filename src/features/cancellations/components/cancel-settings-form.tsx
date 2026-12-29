"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { saveCancelSettings } from "../actions";
import {
  CANCEL_HOURS,
  LATE_PERCENT,
  LATE_RULES,
  cancelSettingsSchema,
  type CancelSettings,
  type LateRule,
} from "../schemas";

/** A whole number typed in a box, or NaN. Pure. */
function wholeOf(text: string): number {
  return /^\d{1,3}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
}

/**
 * The owner's cancel rules (spec 0011, AC-32), on the payment settings
 * screen: how many hours before kickoff free leaving ends on a new game,
 * what a late drop owes, and whether a player may hand their spot to a
 * friend. A change applies to later games and later drops only.
 */
export function CancelSettingsForm({
  initial,
}: {
  readonly initial: CancelSettings;
}) {
  const t = useTranslations("cancellations.settings");
  const tAll = useTranslations();
  const router = useRouter();
  const ids = {
    title: useId(),
    hours: useId(),
    hoursHelp: useId(),
    rule: useId(),
    percent: useId(),
    percentHelp: useId(),
    handOver: useId(),
    handOverHelp: useId(),
    error: useId(),
  };
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [hoursText, setHoursText] = useState(String(initial.cancelHours));
  const [rule, setRule] = useState<LateRule>(initial.lateRule);
  const [percentText, setPercentText] = useState(
    String(initial.latePartPercent),
  );
  const [handOverOn, setHandOverOn] = useState(initial.handOverOn);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const parsed = cancelSettingsSchema.safeParse({
      cancelHours: wholeOf(hoursText),
      lateRule: rule,
      // The percent box shows only for "part"; the stored value is kept otherwise.
      latePartPercent:
        rule === "part" ? wholeOf(percentText) : initial.latePartPercent,
      handOverOn,
    });
    if (!parsed.success) {
      setError(
        t("invalid", {
          minHours: CANCEL_HOURS.min,
          maxHours: CANCEL_HOURS.max,
          minPercent: LATE_PERCENT.min,
          maxPercent: LATE_PERCENT.max,
        }),
      );
      return;
    }
    setError(undefined);
    setBusy(true);
    // The request id is kept when the call is lost, so trying again saves once.
    const result = await saveCancelSettings({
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

      <div className="flex flex-col gap-2">
        <label htmlFor={ids.hours} className="type-label">
          {t("hours")}
        </label>
        <Input
          id={ids.hours}
          type="number"
          inputMode="numeric"
          min={CANCEL_HOURS.min}
          max={CANCEL_HOURS.max}
          step={1}
          value={hoursText}
          aria-invalid={invalid}
          aria-describedby={describedBy(ids.hoursHelp)}
          onChange={(event) => setHoursText(event.target.value)}
          className="max-w-40 tabular-nums"
        />
        <p id={ids.hoursHelp} className="text-text-muted type-small">
          {t("hoursHelp")}
        </p>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend id={ids.rule} className="mb-2 type-label">
          {t("rule")}
        </legend>
        {LATE_RULES.map((option) => (
          <label
            key={option}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-hairline p-3 has-checked:border-highlight"
          >
            <input
              type="radio"
              name="late-rule"
              value={option}
              checked={rule === option}
              onChange={() => setRule(option)}
              className="mt-1 size-5 accent-highlight"
            />
            <span className="flex flex-col gap-1">
              <span className="font-semibold">{t(`rules.${option}.name`)}</span>
              <span className="text-text-muted type-small">
                {t(`rules.${option}.help`)}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {rule === "part" ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.percent} className="type-label">
            {t("percent")}
          </label>
          <Input
            id={ids.percent}
            type="number"
            inputMode="numeric"
            min={LATE_PERCENT.min}
            max={LATE_PERCENT.max}
            step={1}
            value={percentText}
            aria-invalid={invalid}
            aria-describedby={describedBy(ids.percentHelp)}
            onChange={(event) => setPercentText(event.target.value)}
            className="max-w-40 tabular-nums"
          />
          <p id={ids.percentHelp} className="text-text-muted type-small">
            {t("percentHelp")}
          </p>
        </div>
      ) : undefined}

      <div className="flex min-h-11 items-center justify-between gap-4">
        <span className="flex flex-col gap-1">
          <label htmlFor={ids.handOver} className="type-label">
            {t("handOver")}
          </label>
          <span id={ids.handOverHelp} className="text-text-muted type-small">
            {t("handOverHelp")}
          </span>
        </span>
        <Switch
          id={ids.handOver}
          checked={handOverOn}
          aria-describedby={ids.handOverHelp}
          onCheckedChange={(checked) => setHandOverOn(checked)}
        />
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
