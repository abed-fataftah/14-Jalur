"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";

/** A burst of approvals gives one refresh, not many (spec 0001). */
const SIGNAL_WAIT = 1500;

/**
 * Listens on the club's payments signal (spec 0008, umbrella "Live
 * screens") and reads the page again 1.5 seconds after a signal, when the
 * channel comes back after a drop, and when the tab gets focus. The signal
 * carries no data: every privacy rule stays in the read.
 */
export function usePaymentsLive(clubId: string): void {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dropped = useRef(false);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    const refreshSoon = (wait: number) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => router.refresh(), wait);
    };

    const channel = supabase
      .channel(`payments:${clubId}`, { config: { private: true } })
      .on("broadcast", { event: "changed" }, () => refreshSoon(SIGNAL_WAIT))
      .subscribe((status) => {
        if (status === "SUBSCRIBED" && dropped.current) {
          dropped.current = false;
          refreshSoon(0);
          return;
        }
        if (
          status === "CHANNEL_ERROR" ||
          status === "TIMED_OUT" ||
          status === "CLOSED"
        ) {
          dropped.current = true;
        }
      });

    const onFocus = () => {
      if (document.visibilityState === "visible") {
        refreshSoon(0);
      }
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);

    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      void supabase.removeChannel(channel);
    };
  }, [clubId, router]);
}

type PaymentsLiveProps = {
  readonly clubId: string;
};

/** Mounts the payments signal on a server rendered page. Renders nothing. */
export function PaymentsLive({ clubId }: PaymentsLiveProps) {
  usePaymentsLive(clubId);
  return undefined;
}
