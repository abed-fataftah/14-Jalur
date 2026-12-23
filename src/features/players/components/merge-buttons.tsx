"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ErrorMessageKey } from "@/lib/errors";
import { mergePeople, undoMerge } from "../actions";

type ConfirmProps = {
  readonly openLabel: string;
  readonly openAriaLabel?: string;
  readonly question: string;
  readonly yesLabel: string;
  readonly run: () => Promise<{ ok: boolean; messageKey?: ErrorMessageKey }>;
  readonly doneMessage: string;
};

/** A button that asks once in place, then runs the action. */
function ConfirmInPlace({
  openLabel,
  openAriaLabel,
  question,
  yesLabel,
  run,
  doneMessage,
}: ConfirmProps) {
  const t = useTranslations();
  const ids = { error: useId() };
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ErrorMessageKey>();

  if (!asking) {
    return (
      <Button
        type="button"
        variant="secondary"
        size="dense"
        aria-label={openAriaLabel}
        onClick={() => setAsking(true)}
      >
        {openLabel}
      </Button>
    );
  }

  const confirm = async () => {
    setPending(true);
    setError(undefined);
    const result = await run();
    setPending(false);
    if (!result.ok) {
      setError(result.messageKey);
      return;
    }
    toast.success(doneMessage);
    setAsking(false);
  };

  return (
    <div role="group" className="flex flex-col items-start gap-2">
      <p>{question}</p>
      <p id={ids.error} aria-live="polite" className="text-danger type-small">
        {error === undefined ? "" : t(error)}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="danger"
          size="dense"
          loading={pending}
          onClick={() => void confirm()}
          aria-describedby={ids.error}
        >
          {yesLabel}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="dense"
          disabled={pending}
          onClick={() => setAsking(false)}
        >
          {t("players.merge.cancel")}
        </Button>
      </div>
    </div>
  );
}

type MergeCandidateProps = {
  readonly memberId: string;
  readonly keepPersonId: string;
  readonly keepName: string;
  readonly mergePersonId: string;
  readonly mergeName: string;
};

/** Merge one found record into the player whose page this is (AC-16). */
export function MergeCandidate({
  memberId,
  keepPersonId,
  keepName,
  mergePersonId,
  mergeName,
}: MergeCandidateProps) {
  const t = useTranslations("players.merge");
  const router = useRouter();
  const [requestId] = useState(() => crypto.randomUUID());

  return (
    <ConfirmInPlace
      openLabel={t("yes")}
      openAriaLabel={t("pick", { name: mergeName })}
      question={t("confirm", { name: mergeName, keep: keepName })}
      yesLabel={t("yes")}
      doneMessage={t("done")}
      run={async () => {
        const result = await mergePeople({
          requestId,
          memberId,
          keepPersonId,
          mergePersonId,
        });
        if (result.ok) {
          router.replace(`/admin/players/${memberId}`);
        }
        return result;
      }}
    />
  );
}

type UndoMergeProps = {
  readonly memberId: string;
  readonly mergeId: string;
  readonly mergedName: string;
};

/** Undo one live merge into this player (AC-17, owner only). */
export function UndoMergeButton({
  memberId,
  mergeId,
  mergedName,
}: UndoMergeProps) {
  const t = useTranslations("players.merge");
  const [requestId] = useState(() => crypto.randomUUID());

  return (
    <ConfirmInPlace
      openLabel={t("undo")}
      openAriaLabel={t("undoLabel", { name: mergedName })}
      question={t("undoConfirm", { name: mergedName })}
      yesLabel={t("undoYes")}
      doneMessage={t("undone")}
      run={() => undoMerge({ requestId, memberId, mergeId })}
    />
  );
}
