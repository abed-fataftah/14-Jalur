import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { clubCancelHours } from "@/features/cancellations/queries";
import { GameForm } from "@/features/games/components/game-form";
import { listFields } from "@/features/games/queries";
import { DEFAULT_HOLD_MINUTES, KEEPER_HOURS } from "@/features/games/schemas";
import { adminGate } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";
import { localParts } from "@/lib/game-time";
import { FORMATION_PRESETS } from "@/lib/pitch/formations";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("gameForm");
  return { title: t("new"), robots: { index: false, follow: false } };
}

// New game (spec 0005, AC-1; pages/game-form.md): the owner and helpers with
// the games power.
export default async function NewGamePage() {
  const caller = await getCaller();
  const gate = adminGate(caller, "/admin/games/new", "games");
  if (gate.kind === "signIn") {
    redirect(gate.to);
  }
  if (gate.kind === "noAccess") {
    return (
      <SupportScreen
        kind="noAccess"
        viewer={toViewer(caller)}
        onRetry={undefined}
      />
    );
  }

  // A new game starts with the club's free leaving hours (spec 0011, AC-1).
  const [fields, { timeZone }, cancelHours] = await Promise.all([
    listFields(gate.caller),
    getClubSettings(),
    clubCancelHours(gate.caller.clubId),
  ]);
  const [onlyField] = fields.length === 1 ? fields : [];

  return (
    <GameForm
      mode={{ kind: "new" }}
      fields={fields}
      today={localParts(new Date(), timeZone).date}
      cancelHref="/"
      initial={{
        name: "",
        fieldId: onlyField?.id ?? "",
        localDate: "",
        localStart: "",
        durationMinutes: 90,
        playersPerSide: 7,
        formation: FORMATION_PRESETS[7][0] ?? "2-3-1",
        playerLimit: 14,
        price: "",
        fieldCost: "",
        positionsMatter: true,
        keepersOpenHours: KEEPER_HOURS.fallback,
        repeatWeekly: false,
        paymentTiming: "later",
        holdMinutes: DEFAULT_HOLD_MINUTES,
        cancelHours,
      }}
    />
  );
}
