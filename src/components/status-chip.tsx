import { CheckIcon, CircleIcon, SquareIcon, XIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

export type StatusKind = "open" | "full" | "cancelled" | "in";

type StatusLook = {
  readonly variant: "success" | "highlight" | "danger";
  readonly icon: LucideIcon;
  readonly filled: boolean;
};

const LOOKS: Readonly<Record<StatusKind, StatusLook>> = {
  open: { variant: "success", icon: CircleIcon, filled: true },
  full: { variant: "highlight", icon: SquareIcon, filled: true },
  cancelled: { variant: "danger", icon: XIcon, filled: false },
  in: { variant: "success", icon: CheckIcon, filled: false },
};

type StatusChipProps = {
  readonly kind: StatusKind;
};

/** A game's status as a chip: always a mark and a word, never colour alone. */
export function StatusChip({ kind }: StatusChipProps) {
  const t = useTranslations("status");
  const look = LOOKS[kind];
  const Icon = look.icon;

  return (
    <Badge variant={look.variant}>
      <Icon
        aria-hidden="true"
        className={look.filled ? "fill-current" : undefined}
      />
      {t(kind)}
    </Badge>
  );
}
