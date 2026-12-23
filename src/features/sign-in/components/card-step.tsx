"use client";

import { useId, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { CheckIcon } from "lucide-react";
import { cn } from "cn";
import { PlayerCard } from "@/components/pitch/player-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Position } from "@/lib/auth/caller";
import { POSITIONS } from "../schemas";
import { ErrorLine, type ShownError } from "./shown-error";
import { StepHeading } from "./step-heading";

type CardStepProps = {
  readonly name: string;
  readonly position: Position;
  readonly onName: (name: string) => void;
  readonly onPosition: (position: Position) => void;
  readonly onSubmit: () => void;
  readonly saving: boolean;
  readonly error: ShownError | undefined;
  /** A free name offered after display_name_taken. */
  readonly suggestion: string | undefined;
  readonly takeFocus: boolean;
};

/** Step 3: the display name and favourite position, with the card drawn live. */
export function CardStep({
  name,
  position,
  onName,
  onPosition,
  onSubmit,
  saving,
  error,
  suggestion,
  takeFocus,
}: CardStepProps) {
  const t = useTranslations("card");
  const ids = {
    name: useId(),
    help: useId(),
    error: useId(),
    position: useId(),
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      <StepHeading takeFocus={takeFocus}>{t("title")}</StepHeading>
      <p className="text-text-muted">{t("body")}</p>

      <div className="flex items-start gap-4">
        <figure aria-label={t("preview")} className="flex-none">
          <PlayerCard
            skin="gold"
            size="medium"
            state="yours"
            name={name.trim() === "" ? "?" : name.trim()}
            spotRole={position === "any" ? undefined : position}
            photoUrl={undefined}
            gamesPlayed={undefined}
            onSelect={undefined}
          />
        </figure>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <label htmlFor={ids.name} className="type-label">
            {t("name.label")}
          </label>
          <Input
            id={ids.name}
            value={name}
            onChange={(event) => onName(event.target.value)}
            maxLength={40}
            autoComplete="nickname"
            readOnly={saving}
            aria-invalid={error !== undefined || undefined}
            aria-describedby={`${ids.help} ${ids.error}`}
          />
          <p id={ids.help} className="text-text-muted type-small">
            {t("name.help")}
          </p>
          <ErrorLine id={ids.error} error={error} />
          {suggestion === undefined ? undefined : (
            <button
              type="button"
              onClick={() => onName(suggestion)}
              className="inline-flex min-h-11 items-center self-start text-highlight underline-offset-4 type-label hover:underline"
            >
              {t("name.useSuggestion", { name: suggestion })}
            </button>
          )}
        </div>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend id={ids.position} className="mb-2 type-label">
          {t("position.label")}
        </legend>
        <div className="flex flex-wrap gap-2">
          {POSITIONS.map((value) => {
            const picked = value === position;
            return (
              <label
                key={value}
                className={cn(
                  "relative inline-flex min-h-11 cursor-pointer items-center",
                )}
              >
                <input
                  type="radio"
                  name="favourite-position"
                  value={value}
                  checked={picked}
                  onChange={() => onPosition(value)}
                  disabled={saving}
                  className="peer sr-only"
                />
                <span
                  className={cn(
                    "inline-flex h-10 items-center gap-1.5 rounded-full border px-4 transition-colors duration-(--dur-fast-2) ease-(--ease-standard) type-label peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-highlight",
                    picked
                      ? "border-highlight bg-surface-2 text-text"
                      : "border-edge text-text-muted hover:border-text-muted",
                  )}
                >
                  {picked ? (
                    <CheckIcon aria-hidden="true" className="size-4" />
                  ) : undefined}
                  {t(`position.${value}`)}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <Button type="submit" className="w-full" loading={saving}>
        {t("create")}
      </Button>
      <p className="text-text-muted type-small">{t("photo.later")}</p>
    </form>
  );
}
