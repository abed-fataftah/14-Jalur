"use client";

import { useEffect } from "react";
import { SupportScreen } from "@/components/shell/support-screen";
import { logScreenError } from "@/lib/screen-error";

/**
 * The error screen for a failure inside a layout. A folder's own error screen
 * cannot catch its layout, so this one shows with no shell around it.
 */
export default function RootErrorScreen({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    logScreenError(error);
  }, [error]);

  return (
    <main
      id="main"
      tabIndex={-1}
      className="flex flex-1 flex-col px-(--j-gutter-phone) md:px-(--j-gutter-laptop)"
    >
      <meta name="robots" content="noindex" />
      <SupportScreen kind="error" viewer={undefined} onRetry={retry} />
    </main>
  );
}
