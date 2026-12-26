"use client";

import { useId, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { CheckIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useQuickUndo } from "@/features/activity/components/use-quick-undo";
import { POWERS, type Power } from "@/lib/auth/roles";
import type { ErrorMessageKey } from "@/lib/errors";
import { setHelperPowers, setRole } from "../actions";

type RoleControlsProps = {
  readonly memberId: string;
  readonly role: "helper" | "player";
  /** False when the member is not an active account (AC-12). */
  readonly canChangeRole: boolean;
  readonly powers: readonly Power[];
};

const CHIP =
  "inline-flex h-10 items-center gap-1.5 rounded-full border px-4 type-label transition-colors duration-(--dur-fast-2) ease-(--ease-standard) peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-highlight peer-disabled:opacity-50";

function chip(picked: boolean): string {
  return cn(
    CHIP,
    picked
      ? "border-highlight bg-surface-2 text-text"
      : "border-edge text-text-muted hover:border-text-muted",
  );
}

/**
 * The owner's controls on a player page: player or helper, and the helper's
 * powers. Shown to the owner only; the database checks again (AC-12, AC-13).
 * A save shows success only after the server said so.
 */
export function RoleControls({
  memberId,
  role,
  canChangeRole,
  powers,
}: RoleControlsProps) {
  const t = useTranslations("players");
  const tAll = useTranslations();
  const quickUndo = useQuickUndo();
  const ids = { role: useId(), roleError: useId(), powersError: useId() };

  const [wantedRole, setWantedRole] = useState(role);
  const [wantedPowers, setWantedPowers] = useState<readonly Power[]>(powers);
  const [saving, setSaving] = useState<"role" | "powers" | undefined>();
  const [roleError, setRoleError] = useState<ErrorMessageKey | undefined>();
  const [powersError, setPowersError] = useState<ErrorMessageKey | undefined>();

  const saveRole = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving("role");
    setRoleError(undefined);
    const result = await setRole({
      requestId: crypto.randomUUID(),
      memberId,
      role: wantedRole,
    });
    setSaving(undefined);
    if (!result.ok) {
      setRoleError(result.messageKey);
      return;
    }
    quickUndo(t("roleForm.saved"), result.data.activityId, undefined);
  };

  const savePowers = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving("powers");
    setPowersError(undefined);
    const result = await setHelperPowers({
      requestId: crypto.randomUUID(),
      memberId,
      powers: [...wantedPowers],
    });
    setSaving(undefined);
    if (!result.ok) {
      setPowersError(result.messageKey);
      return;
    }
    quickUndo(t("powers.saved"), result.data.activityId, undefined);
  };

  const toggle = (power: Power) =>
    setWantedPowers((current) =>
      current.includes(power)
        ? current.filter((item) => item !== power)
        : POWERS.filter((item) => item === power || current.includes(item)),
    );

  return (
    <div className="flex flex-col gap-8">
      <form onSubmit={saveRole} className="flex flex-col gap-3">
        <fieldset
          className="flex flex-col gap-2"
          disabled={!canChangeRole || saving !== undefined}
          aria-describedby={`${ids.role} ${ids.roleError}`}
        >
          <legend className="mb-2 type-h3">{t("roleForm.title")}</legend>
          <p id={ids.role} className="text-text-muted type-small">
            {t("roleForm.help")}
          </p>
          <div className="flex flex-wrap gap-2">
            {(["player", "helper"] as const).map((value) => (
              <label key={value} className="inline-flex min-h-11 items-center">
                <input
                  type="radio"
                  name="role"
                  value={value}
                  checked={wantedRole === value}
                  onChange={() => setWantedRole(value)}
                  className="peer sr-only"
                />
                <span className={chip(wantedRole === value)}>
                  {wantedRole === value ? (
                    <CheckIcon aria-hidden="true" className="size-4" />
                  ) : undefined}
                  {t(`role.${value}`)}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <p
          id={ids.roleError}
          aria-live="polite"
          className="text-danger type-small"
        >
          {roleError === undefined ? "" : tAll(roleError)}
        </p>
        <Button
          type="submit"
          variant="secondary"
          className="self-start"
          loading={saving === "role"}
          disabled={!canChangeRole || wantedRole === role}
        >
          {t("roleForm.save")}
        </Button>
      </form>

      {role === "helper" ? (
        <form onSubmit={savePowers} className="flex flex-col gap-3">
          <fieldset
            className="flex flex-col gap-2"
            disabled={saving !== undefined}
            aria-describedby={ids.powersError}
          >
            <legend className="mb-2 type-h3">{t("powers.title")}</legend>
            <p className="text-text-muted type-small">{t("powers.help")}</p>
            <div className="flex flex-wrap gap-2">
              {POWERS.map((power) => {
                const picked = wantedPowers.includes(power);
                return (
                  <label
                    key={power}
                    className="inline-flex min-h-11 items-center"
                  >
                    <input
                      type="checkbox"
                      name="powers"
                      value={power}
                      checked={picked}
                      onChange={() => toggle(power)}
                      className="peer sr-only"
                    />
                    <span className={chip(picked)}>
                      {picked ? (
                        <CheckIcon aria-hidden="true" className="size-4" />
                      ) : undefined}
                      {t(`powers.${power}`)}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <p
            id={ids.powersError}
            aria-live="polite"
            className="text-danger type-small"
          >
            {powersError === undefined ? "" : tAll(powersError)}
          </p>
          <Button
            type="submit"
            variant="secondary"
            className="self-start"
            loading={saving === "powers"}
          >
            {t("powers.save")}
          </Button>
        </form>
      ) : undefined}
    </div>
  );
}
