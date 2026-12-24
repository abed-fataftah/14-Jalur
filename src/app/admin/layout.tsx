import type { Metadata } from "next";
import { OwnerShell } from "@/components/shell/owner-shell";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const viewer = toViewer(await getCaller());

  return <OwnerShell viewer={viewer}>{children}</OwnerShell>;
}
