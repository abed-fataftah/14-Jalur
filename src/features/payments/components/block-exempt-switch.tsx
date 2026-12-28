"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { Switch } from "@/components/ui/switch";
import { setBlockExempt } from "../actions";
import { MAX_EXEMPT_NOTE } from "../schemas";

type BlockExemptSwitchProps = {
  readonly personId: string;
  readonly name: string;
  /** The exception's note when it is on, else undefined. */
  readonly note: string | undefined;
};

/**
 * The booking exception on the owed list (spec 0008, AC-40): a switch that
 * lets a blocked player keep booking. Turning it on asks for a short note;
 * turning it off saves at once. Postgres decides who may.
 */
export function BlockExemptSwitch({
  personId,
  name,
  note,
}: BlockExemptSwitchProps) {
  const t = useTranslations("payments.exempt");
  const tAll = useTranslations();
  const router = useRouter();
  const labelId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const on = note !== undefined;

  const turnOff = async () => {
    setBusy(true);
    const result = await setBlockExempt({
      requestId: crypto.randomUUID(),
      personId,
      on: false,
    });
    setBusy(false);
    if (!result.ok) {
      toast.error(tAll(result.messageKey));
      return;
    }
    toast.success(t("offSaved", { name }));
    router.refresh();
  };

  return (
    <span className="flex items-center gap-2">
      <span id={labelId} className="type-small">
        {t("switch")}
      </span>
      <Switch
        checked={on}
        disabled={busy}
        aria-labelledby={labelId}
        aria-description={t("switchHelp", { name })}
        onCheckedChange={(next) => {
          if (next) {
            setOpen(true);
          } else {
            void turnOff();
          }
        }}
      />
      <ResponsiveSheet
        open={open}
        onOpenChange={setOpen}
        title={t("title", { name })}
      >
        {open ? (
          <ExemptForm
            personId={personId}
            name={name}
            onSaved={() => setOpen(false)}
          />
        ) : undefined}
      </ResponsiveSheet>
    </span>
  );
}

function ExemptForm({
  personId,
  name,
  onSaved,
}: {
  readonly personId: string;
  readonly name: string;
  readonly onSaved: () => void;
}) {
  const t = useTranslations("payments.exempt");
  const tAll = useTranslations();
  const router = useRouter();
  const ids = { note: useId(), error: useId() };
  // One request id per form: a retry after a lost reply saves once.
  const [requestId] = useState(() => crypto.randomUUID());
  const [text, setText] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (text.trim() === "") {
      setError(tAll("errors.reason_required"));
      return;
    }
    setError(undefined);
    setBusy(true);
    const result = await setBlockExempt({
      requestId,
      personId,
      on: true,
      note: text,
    });
    setBusy(false);
    if (!result.ok) {
      setError(tAll(result.messageKey));
      return;
    }
    toast.success(t("onSaved", { name }));
    onSaved();
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-text-muted">{t("help", { name })}</p>
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.note} className="type-label">
          {t("note")}
        </label>
        <Input
          id={ids.note}
          value={text}
          maxLength={MAX_EXEMPT_NOTE}
          disabled={busy}
          aria-invalid={error !== undefined}
          aria-describedby={error === undefined ? undefined : ids.error}
          onChange={(event) => setText(event.target.value)}
        />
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
        {busy ? t("saving") : t("save")}
      </Button>
    </div>
  );
}
