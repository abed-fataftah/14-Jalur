import type { Metadata } from "next";
import { OwnerShell } from "@/components/shell/owner-shell";
import { failedNoticeCount } from "@/features/notices/queries";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { logger } from "@/lib/logger";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/** The failed message count for the nav; a failed read shows no count rather than breaking every owner page. */
async function failedCount(
  caller: Awaited<ReturnType<typeof getCaller>>,
): Promise<number> {
  try {
    return await failedNoticeCount(caller);
  } catch (error) {
    logger.warn("notices.failed_count_unavailable", {
      message: error instanceof Error ? error.message : "unknown",
    });
    return 0;
  }
}

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const caller = await getCaller();
  const viewer = toViewer(caller);
  const failed = await failedCount(caller);

  return (
    <OwnerShell viewer={viewer} navCounts={{ "/admin/messages": failed }}>
      {children}
    </OwnerShell>
  );
}
