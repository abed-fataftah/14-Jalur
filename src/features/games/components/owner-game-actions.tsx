"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CopyIcon } from "lucide-react";
import { cn } from "cn";
import { Button, buttonVariants } from "@/components/ui/button";
import type { ErrorMessageKey } from "@/lib/errors";
import { cancelGame, stopSeries } from "../actions";
import { ConfirmDialog } from "./confirm-dialog";

type OwnerGameActionsProps = {
  readonly gameId: string;
  /** The full /g/[gameId] address. */
  readonly gameUrl: string;
  readonly bookedCount: number;
  /** Open and before kickoff: Edit and Cancel show. */
  readonly changeable: boolean;
  readonly cancelled: boolean;
  readonly seriesRunning: boolean;
};

/** Copy link and Edit game, for the title row. */
export function OwnerGameTopActions({
  gameId,
  gameUrl,
  changeable,
}: Pick<OwnerGameActionsProps, "gameId" | "gameUrl" | "changeable">) {
  const t = useTranslations("ownerGame");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(gameUrl);
      toast.success(t("copied"));
    } catch {
      toast.error(t("copyFailed", { url: gameUrl }));
    }
  };

  return (
    <div className="flex flex-wrap gap-3">
      <Button type="button" variant="secondary" onClick={() => void copy()}>
        <CopyIcon aria-hidden="true" />
        {t("copy")}
      </Button>
      {changeable ? (
        <Link
          href={`/admin/games/${gameId}/edit`}
          className={buttonVariants({ variant: "secondary" })}
        >
          {t("edit")}
        </Link>
      ) : undefined}
    </div>
  );
}

/**
 * Cancel this game (with the two choices for a weekly game) and, for a
 * cancelled game whose series still runs, Stop the weekly game (AC-8,
 * AC-10). Each opens a confirm whose focus starts on "Keep it". The screen
 * changes only after the server returns.
 */
export function OwnerGameDangerActions({
  gameId,
  bookedCount,
  changeable,
  cancelled,
  seriesRunning,
}: Omit<OwnerGameActionsProps, "gameUrl">) {
  const t = useTranslations("ownerGame");
  const tAll = useTranslations();
  const router = useRouter();
  const [open, setOpen] = useState<"cancel" | "stop" | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorMessageKey | undefined>();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const run = async (
    action: () => ReturnType<typeof cancelGame>,
    done: string,
  ) => {
    setBusy(true);
    setError(undefined);
    const result = await action();
    setBusy(false);
    setOpen(undefined);
    if (!result.ok) {
      setError(result.messageKey);
      return;
    }
    setRequestId(crypto.randomUUID());
    toast.success(done);
    router.refresh();
  };

  const cancelWith = (stop: boolean) =>
    void run(
      () => cancelGame({ requestId, gameId, stopSeries: stop }),
      t("cancel.done"),
    );

  const showCancel = changeable;
  const showStop = cancelled && seriesRunning;
  if (!showCancel && !showStop) {
    return undefined;
  }

  return (
    <div className="flex flex-col items-start gap-2">
      {showCancel ? (
        <Button
          type="button"
          variant="danger"
          onClick={() => setOpen("cancel")}
        >
          {t("cancel.open")}
        </Button>
      ) : undefined}
      {showStop ? (
        <Button type="button" variant="danger" onClick={() => setOpen("stop")}>
          {t("stopSeries.open")}
        </Button>
      ) : undefined}
      <p
        aria-live="polite"
        className={cn("text-danger type-small empty:hidden")}
      >
        {error === undefined ? "" : tAll(error)}
      </p>

      <ConfirmDialog
        open={open === "cancel"}
        onOpenChange={(next) => setOpen(next ? "cancel" : undefined)}
        title={t("cancel.title")}
        body={[
          t("cancel.body", { n: bookedCount }),
          seriesRunning ? t("cancel.seriesBody") : "",
        ]
          .filter((part) => part !== "")
          .join(" ")}
        safeLabel={t("keep")}
        busy={busy}
        choices={
          seriesRunning
            ? [
                {
                  label: t("cancel.thisWeek"),
                  variant: "danger",
                  onPick: () => cancelWith(false),
                },
                {
                  label: t("cancel.stopSeries"),
                  variant: "danger",
                  onPick: () => cancelWith(true),
                },
              ]
            : [
                {
                  label: t("cancel.confirm"),
                  variant: "danger",
                  onPick: () => cancelWith(false),
                },
              ]
        }
      />

      <ConfirmDialog
        open={open === "stop"}
        onOpenChange={(next) => setOpen(next ? "stop" : undefined)}
        title={t("stopSeries.title")}
        body={t("stopSeries.body")}
        safeLabel={t("keep")}
        busy={busy}
        choices={[
          {
            label: t("stopSeries.confirm"),
            variant: "danger",
            onPick: () =>
              void run(
                () => stopSeries({ requestId, gameId }),
                t("stopSeries.done"),
              ),
          },
        ]}
      />
    </div>
  );
}
