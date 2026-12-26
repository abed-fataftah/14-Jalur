"use client";

import { useId, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ErrorMessageKey } from "@/lib/errors";
import { addField } from "../actions";
import { addFieldSchema } from "../schemas";
import type { FieldOption } from "../queries";

type AddFieldDialogProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Called with the new field once the server saved it. */
  readonly onAdded: (field: FieldOption) => void;
};

type DialogError =
  | {
      readonly at: "name";
      readonly key: ErrorMessageKey | "gameForm.err.required";
    }
  | {
      readonly at: "mapUrl";
      readonly key: "gameForm.addFieldDialog.mapUrlInvalid";
    }
  | { readonly at: "form"; readonly key: ErrorMessageKey };

/**
 * "Add a field" from the game form (AC-5): a name, an optional address and
 * an optional https map link. The request id is made when the dialog opens
 * and kept for retries, so a repeat makes one field.
 */
export function AddFieldDialog({
  open,
  onOpenChange,
  onAdded,
}: AddFieldDialogProps) {
  const t = useTranslations("gameForm.addFieldDialog");
  const tAll = useTranslations();
  const ids = {
    name: useId(),
    nameError: useId(),
    address: useId(),
    addressHelp: useId(),
    mapUrl: useId(),
    mapUrlHelp: useId(),
    formError: useId(),
  };
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [mapUrl, setMapUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<DialogError | undefined>();

  const reset = () => {
    setName("");
    setAddress("");
    setMapUrl("");
    setError(undefined);
    setRequestId(crypto.randomUUID());
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = { requestId, name, address, mapUrl };
    const parsed = addFieldSchema.safeParse(input);
    if (!parsed.success) {
      const at = parsed.error.issues[0]?.path[0];
      const shown: DialogError =
        at === "mapUrl"
          ? { at: "mapUrl", key: "gameForm.addFieldDialog.mapUrlInvalid" }
          : { at: "name", key: "gameForm.err.required" };
      setError(shown);
      document.getElementById(at === "mapUrl" ? ids.mapUrl : ids.name)?.focus();
      return;
    }

    setSaving(true);
    setError(undefined);
    const result = await addField(parsed.data);
    setSaving(false);
    if (!result.ok) {
      if (result.error === "field_name_taken") {
        setError({ at: "name", key: result.messageKey });
        document.getElementById(ids.name)?.focus();
      } else {
        setError({ at: "form", key: result.messageKey });
      }
      return;
    }

    toast.success(t("added"));
    onAdded({ id: result.data.fieldId, name: result.data.name });
    reset();
    onOpenChange(false);
  };

  const errorFor = (at: DialogError["at"]): string | undefined =>
    error?.at === at ? tAll(error.key) : undefined;

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={(next) => {
        if (!saving) {
          onOpenChange(next);
        }
      }}
      title={t("title")}
    >
      <form onSubmit={save} noValidate className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.name} className="type-label">
            {t("name")}
          </label>
          <Input
            id={ids.name}
            value={name}
            maxLength={60}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
            aria-invalid={errorFor("name") === undefined ? undefined : true}
            aria-describedby={ids.nameError}
          />
          <p id={ids.nameError} className="text-danger type-small">
            {errorFor("name") ?? ""}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.address} className="type-label">
            {t("address")}
          </label>
          <Input
            id={ids.address}
            value={address}
            maxLength={200}
            autoComplete="street-address"
            onChange={(event) => setAddress(event.target.value)}
            aria-describedby={ids.addressHelp}
          />
          <p id={ids.addressHelp} className="text-text-muted type-small">
            {t("addressHelp")}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.mapUrl} className="type-label">
            {t("mapUrl")}
          </label>
          <Input
            id={ids.mapUrl}
            type="url"
            inputMode="url"
            value={mapUrl}
            maxLength={2000}
            onChange={(event) => setMapUrl(event.target.value)}
            aria-invalid={errorFor("mapUrl") === undefined ? undefined : true}
            aria-describedby={ids.mapUrlHelp}
          />
          <p
            id={ids.mapUrlHelp}
            className={
              errorFor("mapUrl") === undefined
                ? "text-text-muted type-small"
                : "text-danger type-small"
            }
          >
            {errorFor("mapUrl") ?? t("mapUrlHelp")}
          </p>
        </div>
        <p
          id={ids.formError}
          aria-live="polite"
          className="text-danger type-small"
        >
          {errorFor("form") ?? ""}
        </p>
        <div className="flex flex-wrap justify-end gap-3">
          <Button
            type="button"
            variant="secondary"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t("cancel")}
          </Button>
          <Button type="submit" variant="secondary" loading={saving}>
            {t("save")}
          </Button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}
