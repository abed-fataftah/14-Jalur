import {
  CheckIcon,
  CircleDashedIcon,
  ClockIcon,
  WalletIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { payStateLabel, type PayStateLabel } from "../lib/states";
import type { PayState, RejectReason } from "../schemas";

type Look = {
  readonly variant: "neutral" | "success" | "warning" | "danger";
  readonly icon: LucideIcon;
};

const LOOKS: Readonly<Record<PayStateLabel["kind"], Look>> = {
  unpaid: { variant: "warning", icon: CircleDashedIcon },
  proofSent: { variant: "neutral", icon: ClockIcon },
  rejected: { variant: "danger", icon: XIcon },
  paid: { variant: "success", icon: CheckIcon },
  paidCredit: { variant: "success", icon: WalletIcon },
  paidBy: { variant: "success", icon: CheckIcon },
};

type PayStateChipProps = {
  readonly state: PayState;
  readonly paidByName: string | undefined;
  readonly rejectReason: RejectReason | undefined;
};

/**
 * A booking's money state as a chip (spec 0008, AC-8): always a mark and a
 * word, never colour alone. Nothing for a free booking.
 */
export function PayStateChip({
  state,
  paidByName,
  rejectReason,
}: PayStateChipProps) {
  const t = useTranslations("payments.state");
  const tReason = useTranslations("payments.reason");
  const label = payStateLabel(state, paidByName, rejectReason);
  if (label === undefined) {
    return undefined;
  }
  const look = LOOKS[label.kind];
  const Icon = look.icon;
  const words = (() => {
    switch (label.kind) {
      case "rejected":
        return label.reason === undefined
          ? t("rejectedPlain")
          : t("rejected", { reason: tReason(label.reason) });
      case "paidBy":
        return t("paidBy", { name: label.name });
      case "unpaid":
      case "proofSent":
      case "paid":
      case "paidCredit":
        return t(label.kind);
    }
  })();

  return (
    <Badge variant={look.variant} className="max-w-full">
      <Icon aria-hidden="true" />
      <span className="truncate">{words}</span>
    </Badge>
  );
}
