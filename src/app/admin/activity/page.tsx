import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { ActivityFilters } from "@/features/activity/components/activity-filters";
import { ActivityList } from "@/features/activity/components/activity-list";
import {
  activityActorName,
  listActivity,
  readableAreas,
} from "@/features/activity/queries";
import {
  activityActorFilterSchema,
  type ActivityFilter,
} from "@/features/activity/schemas";
import { adminGate } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("activity");
  return { title: t("feed.title"), robots: { index: false, follow: false } };
}

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

// The club feed (spec 0007, AC-4): every change the caller may read, newest
// first, filtered by area and by who did it. The owner and any active
// helper open it; Postgres decides which rows each one reads (AC-3).
export default async function ActivityPage({
  searchParams,
}: PageProps<"/admin/activity">) {
  const caller = await getCaller();
  const gate = adminGate(caller, "/admin/activity");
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

  const params = await searchParams;
  const areas = readableAreas(gate.caller);
  const area = areas.find((choice) => choice === one(params.area));
  const whoParsed = activityActorFilterSchema.safeParse(one(params.who));
  const actor = whoParsed.success ? whoParsed.data : undefined;
  const filter: ActivityFilter = { area, actor };

  const [page, { timeZone, currency }, t, actorName] = await Promise.all([
    listActivity(gate.caller, filter, undefined),
    getClubSettings(),
    getTranslations("activity"),
    actor === undefined || actor === "system" || actor === "unknown"
      ? undefined
      : activityActorName(gate.caller, actor),
  ]);
  const whoLabel =
    actor === "system"
      ? t("system")
      : actor === "unknown"
        ? t("beforeRecords")
        : (actorName ?? t("someone"));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">{t("feed.title")}</h1>
        <p className="max-w-prose text-text-muted">{t("feed.intro")}</p>
      </div>
      <ActivityFilters
        areas={areas}
        area={area}
        who={
          actor === undefined ? undefined : { value: actor, label: whoLabel }
        }
      />
      <ActivityList
        page={page}
        filter={filter}
        timeZone={timeZone}
        currency={currency}
        showGame
      />
    </div>
  );
}
