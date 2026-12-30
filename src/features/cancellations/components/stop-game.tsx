"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { CloudRainIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { formatMoney, ringgitToSen, senToRinggitText } from "@/lib/money";
import { stopGame } from "../actions";
import { suggestedStopPriceSen } from "../schemas";

type StopGameProps = {
  readonly gameId: string;
  readonly version: number;
  /** The game price: the highest stop price. */
  readonly priceSen: number;
  readonly startsAt: string;
  readonly durationMinutes: number;
  /** The current stop price, when the game was stopped already. */
  readonly stoppedPriceSen: number | undefined;
  readonly currency: string;
};

/**
 * "Stop this game" for a game cut short (spec 0011, AC-16, AC-17): one
 * price from 0 to the game price. The box starts at the share of time
 * played, empty after the game's end, or at the current price when the
 * game was stopped already. The request id and the game version are taken
 * each time the sheet opens.
 */
export function StopGame({
  gameId,
  version,
  priceSen,
  startsAt,
  durationMinutes,
  stoppedPriceSen,
  currency,
}: StopGameProps) {
  const t = useTranslations("cancellations.stop");
  const tAll = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const ids = { price: useId(), help: useId(), error: useId() };
  const money = (sen: number) => formatMoney(sen, currency, locale);
  const stopped = stoppedPriceSen !== undefined;

  const [open, setOpen] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  // The version the owner saw when the sheet opened. A live refresh changes
  // the prop while the sheet is open, and sending that would skip the check.
  const [openedVersion, setOpenedVersion] = useState(version);
  const [price, setPrice] = useState("");
  const [ended, setEnded] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const range = { min: money(0), max: money(priceSen) };

  const start = () => {
    const suggested =
      stoppedPriceSen ??
      suggestedStopPriceSen(priceSen, startsAt, durationMinutes, new Date());
    setRequestId(crypto.randomUUID());
    setOpenedVersion(version);
    setPrice(suggested === undefined ? "" : senToRinggitText(suggested));
    setEnded(!stopped && suggested === undefined);
    setError(undefined);
    setOpen(true);
  };

  const save = async () => {
    const parsed = ringgitToSen(price);
    if (!parsed.ok || parsed.sen < 0 || parsed.sen > priceSen) {
      setError(t("priceInvalid", range));
      return;
    }
    setError(undefined);
    setBusy(true);
    const result = await stopGame({
      requestId,
      gameId,
      version: openedVersion,
      priceSen: parsed.sen,
    }).catch(() => undefined);
    setBusy(false);
    if (result === undefined) {
      setError(tAll("errors.general"));
      return;
    }
    if (!result.ok) {
      setError(tAll(result.messageKey));
      if (result.error === "game_changed") {
        router.refresh();
      }
      return;
    }
    toast.success(t("done", { count: result.data.changedCount }));
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <Button
        type="button"
        variant={stopped ? "secondary" : "danger"}
        className="self-start"
        onClick={start}
      >
        <CloudRainIcon aria-hidden="true" />
        {stopped ? t("change") : t("button")}
      </Button>
      <ResponsiveSheet
        open={open}
        onOpenChange={setOpen}
        title={stopped ? t("changeTitle") : t("title")}
      >
        <div className="flex flex-col gap-4">
          <p className="text-text-muted">{t("body")}</p>
          <div className="flex flex-col gap-2">
            <label htmlFor={ids.price} className="type-label">
              {t("price")}
            </label>
            <Input
              id={ids.price}
              inputMode="decimal"
              value={price}
              disabled={busy}
              aria-invalid={error !== undefined}
              aria-describedby={
                error === undefined ? ids.help : `${ids.help} ${ids.error}`
              }
              onChange={(event) => setPrice(event.target.value)}
              className="max-w-40 tabular-nums"
            />
            <p id={ids.help} className="text-text-muted type-small">
              {ended || stopped
                ? t("priceHelpEnded", range)
                : t("priceHelp", range)}
            </p>
            {error === undefined ? undefined : (
              <p id={ids.error} role="alert" className="text-danger type-small">
                {error}
              </p>
            )}
          </div>
          <Button
            type="button"
            className="self-start"
            data-loading={busy ? "" : undefined}
            aria-busy={busy}
            onClick={() => void save()}
          >
            {busy ? t("saving") : stopped ? t("save") : t("confirm")}
          </Button>
        </div>
      </ResponsiveSheet>
    </>
  );
}
