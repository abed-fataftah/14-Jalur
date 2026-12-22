"use client";

import { useEffect } from "react";
import { SupportScreen } from "@/components/shell/support-screen";
import { logScreenError } from "@/lib/screen-error";

/** The error screen for a player page. It shows inside the player shell. */
export default function PlayerErrorScreen({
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
    <>
      <meta name="robots" content="noindex" />
      <SupportScreen kind="error" viewer={undefined} onRetry={retry} />
    </>
  );
}
