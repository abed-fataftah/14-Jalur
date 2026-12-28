import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { MessagesList } from "@/features/notices/components/messages-list";
import { listMessages } from "@/features/notices/queries";
import type { MessagesFilter } from "@/features/notices/schemas";
import { adminGate } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("messagesAdmin");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// The owner's Messages screen (spec 0009, AC-21): WhatsApp sends that
// failed, or all of them, with Retry. The owner and helpers with the
// players power open it; Postgres filters every row by that power over its
// receiver.
export default async function MessagesPage({
  searchParams,
}: PageProps<"/admin/messages">) {
  const caller = await getCaller();
  const gate = adminGate(caller, "/admin/messages", "players");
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
  const filter: MessagesFilter = params.show === "all" ? "all" : "failed";
  const [page, { timeZone }, t] = await Promise.all([
    listMessages(gate.caller, filter, undefined),
    getClubSettings(),
    getTranslations("messagesAdmin"),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">{t("title")}</h1>
        <p className="max-w-prose text-text-muted">{t("intro")}</p>
      </div>
      <MessagesList
        key={filter}
        first={page}
        filter={filter}
        timeZone={timeZone}
      />
    </div>
  );
}
