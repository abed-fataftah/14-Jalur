"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { HandCoinsIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { letOff } from "../actions";
import { MAX_LET_OFF_REASON } from "../schemas";

type LetOffButtonProps = {
  readonly gameId: string;
  readonly bookingId: string;
  readonly name: string;
};

/**
 * "Let off" on a late dropper or a no show who still has a charge (spec
 * 0011, AC-12): a sheet asks for a reason of 1 to 200 characters. The
 * request id is made when the sheet opens, so a retry never lets off twice.
 */
export function LetOffButton({ gameId, bookingId, name }: LetOffButtonProps) {
  const t = useTranslations("payments.letOff");
  const tAll = useTranslations();
  const router = useRouter();
  const ids = { reason: useId(), help: useId(), error: useId() };
  const [open, setOpen] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (reason.trim() === "") {
      setError(t("reasonRequired"));
      return;
    }
    setError(undefined);
    setBusy(true);
    const result = await letOff({ requestId, gameId, bookingId, reason }).catch(
      () => undefined,
    );
    setBusy(false);
    if (result === undefined) {
      setError(tAll("errors.general"));
      return;
    }
    if (!result.ok) {
      setError(tAll(result.messageKey));
      return;
    }
    toast.success(t("done", { name }));
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <button
        type="button"
        className="inline-flex min-h-11 items-center gap-2 underline underline-offset-4 hover:text-highlight"
        aria-label={t("label", { name })}
        onClick={() => {
          setRequestId(crypto.randomUUID());
          setReason("");
          setError(undefined);
          setOpen(true);
        }}
      >
        <HandCoinsIcon aria-hidden="true" className="size-4" />
        {t("button")}
      </button>
      <ResponsiveSheet
        open={open}
        onOpenChange={setOpen}
        title={t("title", { name })}
      >
        <div className="flex flex-col gap-4">
          <p className="text-text-muted">{t("body")}</p>
          <div className="flex flex-col gap-2">
            <label htmlFor={ids.reason} className="type-label">
              {t("reason")}
            </label>
            <Input
              id={ids.reason}
              value={reason}
              maxLength={MAX_LET_OFF_REASON}
              disabled={busy}
              aria-invalid={error !== undefined}
              aria-describedby={
                error === undefined ? ids.help : `${ids.help} ${ids.error}`
              }
              onChange={(event) => setReason(event.target.value)}
            />
            <p id={ids.help} className="text-text-muted type-small">
              {t("reasonHelp")}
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
            {busy ? t("saving") : t("confirm")}
          </Button>
        </div>
      </ResponsiveSheet>
    </>
  );
}
