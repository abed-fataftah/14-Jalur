"use client";

import { useEffect, useRef } from "react";
import type { RealtimeSystemPayload } from "@supabase/supabase-js";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { useLiveRefresh } from "@/lib/use-live-refresh";

/** A burst of notices gives one refresh, not many (spec 0001). */
const SIGNAL_WAIT = 1500;

/**
 * Listens on the person's own private signal, person:<id> (spec 0009,
 * Live bell), and reads the page again 1.5 seconds after a signal, each time
 * the channel can deliver, and when the tab gets focus. The signal
 * carries no data, and only that person may receive it (AC-26).
 */
export function usePersonLive(personId: string): void {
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
        .channel(`person:${personId}`, {
          config: { private: true, broadcast: { replication_ready: true } },
        })
        .on("broadcast", { event: "changed" }, () => refreshSoon(SIGNAL_WAIT))
        // A signal sent before the server can deliver is lost for good, so
        // read again once it can. After a quiet spell that comes seconds
        // after the join: the server is still waking up.
        .on("system", {}, (payload: RealtimeSystemPayload) => {
          if (payload.extension === "system" && payload.status === "ok") {
            refreshSoon(0);
          }
        })
        .subscribe((status) => {
          // In case that word never comes, every join reads again too.
          if (status === "SUBSCRIBED") {
            refreshSoon(SIGNAL_WAIT);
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
  }, [personId, refresh]);
}

type PersonLiveProps = {
  readonly personId: string;
};

/** Mounts the person's signal. Renders nothing. */
export function PersonLive({ personId }: PersonLiveProps) {
  usePersonLive(personId);
  return undefined;
}
