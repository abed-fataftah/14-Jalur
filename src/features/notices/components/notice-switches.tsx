"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { saveNoticeSwitches } from "../actions";
import type { NoticeSwitches as Switches } from "../schemas";

type NoticeSwitchesProps = {
  readonly initial: Switches;
};

const ROWS = [
  { key: "remindGames", label: "remindGames", help: "remindGamesHelp" },
  { key: "notifyNextGame", label: "nextGame", help: "nextGameHelp" },
] as const;

/**
 * The two switches on /notices (spec 0009, AC-17): game reminders and "next
 * week's game is open". Each change saves at once; a save that fails puts
 * the switch back and shows a toast. A kind switched off still shows in the
 * app, it only stops the WhatsApp copy.
 */
export function NoticeSwitches({ initial }: NoticeSwitchesProps) {
  const t = useTranslations("notices.switches");
  const tAll = useTranslations();
  const ids = useId();
  const [saved, setSaved] = useState<Switches>(initial);
  const [shown, setShown] = useState<Switches>(initial);
  const [busy, setBusy] = useState(false);
  const [announce, setAnnounce] = useState("");

  const change = async (key: keyof Switches, on: boolean) => {
    const next = { ...shown, [key]: on };
    setShown(next);
    setBusy(true);
    setAnnounce("");
    // A lost connection rejects the call instead of answering.
    const result = await saveNoticeSwitches(next).catch(() => undefined);
    setBusy(false);
    if (result?.ok !== true) {
      setShown(saved);
      toast.error(tAll(result?.messageKey ?? "errors.general"));
      return;
    }
    setSaved(result.data);
    setShown(result.data);
    setAnnounce(t("saved"));
  };

  return (
    <section
      aria-labelledby={`${ids}-title`}
      className="flex flex-col gap-4 rounded-lg border border-hairline bg-surface-1 p-5 md:p-6"
    >
      <div className="flex flex-col gap-1">
        <h2 id={`${ids}-title`} className="type-h3">
          {t("title")}
        </h2>
        <p className="text-text-muted type-small">{t("intro")}</p>
      </div>
      <ul className="flex flex-col">
        {ROWS.map((row) => (
          <li
            key={row.key}
            className="flex items-start justify-between gap-4 border-b border-hairline py-3 first:pt-0 last:border-b-0 last:pb-0"
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span id={`${ids}-${row.key}`} className="type-label">
                {t(row.label)}
              </span>
              <span
                id={`${ids}-${row.key}-help`}
                className="text-text-muted type-small"
              >
                {t(row.help)}
              </span>
            </span>
            <Switch
              className="mt-0.5"
              checked={shown[row.key]}
              disabled={busy}
              aria-labelledby={`${ids}-${row.key}`}
              aria-describedby={`${ids}-${row.key}-help`}
              onCheckedChange={(on) => void change(row.key, on)}
            />
          </li>
        ))}
      </ul>
      <p className="border-t border-hairline pt-4 text-text-muted type-small">
        {t("always")}
      </p>
      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>
    </section>
  );
}
