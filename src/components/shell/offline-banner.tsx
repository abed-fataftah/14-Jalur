"use client";

import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { WifiOffIcon } from "lucide-react";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/**
 * A banner above every page while the browser reports that it is offline. The
 * status region is always there, so the message is announced when it appears.
 */
export function OfflineBanner() {
  const t = useTranslations("shell");
  const offline = useSyncExternalStore(
    subscribe,
    () => !navigator.onLine,
    () => false,
  );

  return (
    <div role="status">
      {offline ? (
        <p className="flex items-center gap-2 border-b border-warning bg-surface-2 px-(--j-gutter-phone) py-2.5 text-text type-small md:px-(--j-gutter-laptop)">
          <WifiOffIcon
            aria-hidden="true"
            className="size-4 flex-none text-warning"
          />
          {t("offline")}
        </p>
      ) : undefined}
    </div>
  );
}
