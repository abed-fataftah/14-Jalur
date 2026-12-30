"use client";

import { useEffect, useRef } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { useLiveRefresh } from "@/lib/use-live-refresh";

/** A burst of approvals gives one refresh, not many (spec 0001). */
const SIGNAL_WAIT = 1500;

/**
 * Listens on the club's payments signal (spec 0008, umbrella "Live
 * screens") and reads the page again 1.5 seconds after a signal, each time
 * the channel joins, and when the tab gets focus. The signal
 * carries no data: every privacy rule stays in the read.
 */
export function usePaymentsLive(clubId: string): void {
  const refresh = useLiveRefresh();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let stopped = false;
    let channel: ReturnType<typeof supabase.channel> | undefined;
    const refreshSoon = (wait: number) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(refresh, wait);
    };

    // The token must be loaded before the join: a private channel joined
    // without it is refused, and stays deaf until a retry seconds later.
    const listen = async () => {
      await supabase.realtime.setAuth();
      if (stopped) {
        return;
      }
      channel = supabase
        .channel(`payments:${clubId}`, { config: { private: true } })
        .on("broadcast", { event: "changed" }, () => refreshSoon(SIGNAL_WAIT))
        .subscribe((status) => {
          // Every join reads again, the first one too: a signal sent after
          // the page was drawn but before the join is never delivered.
          if (status === "SUBSCRIBED") {
            refreshSoon(0);
          }
        });
    };
    void listen();

    const onFocus = () => {
      if (document.visibilityState === "visible") {
        refreshSoon(0);
      }
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);

    return () => {
      stopped = true;
      clearTimeout(timer.current);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      if (channel !== undefined) {
        void supabase.removeChannel(channel);
      }
    };
  }, [clubId, refresh]);
}

type PaymentsLiveProps = {
  readonly clubId: string;
};

/** Mounts the payments signal on a server rendered page. Renders nothing. */
export function PaymentsLive({ clubId }: PaymentsLiveProps) {
  usePaymentsLive(clubId);
  return undefined;
}
