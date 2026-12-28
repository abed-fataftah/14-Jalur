"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";

/** A burst of notices gives one refresh, not many (spec 0001). */
const SIGNAL_WAIT = 1500;

/**
 * Listens on the person's own private signal, person:<id> (spec 0009,
 * Live bell), and reads the page again 1.5 seconds after a signal, each time
 * the channel joins, and when the tab gets focus. The signal
 * carries no data, and only that person may receive it (AC-26).
 */
export function usePersonLive(personId: string): void {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let stopped = false;
    let channel: ReturnType<typeof supabase.channel> | undefined;
    const refreshSoon = (wait: number) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => router.refresh(), wait);
    };

    // The token must be loaded before the join: a private channel joined
    // without it is refused, and stays deaf until a retry seconds later.
    const listen = async () => {
      await supabase.realtime.setAuth();
      if (stopped) {
        return;
      }
      channel = supabase
        .channel(`person:${personId}`, { config: { private: true } })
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
  }, [personId, router]);
}

type PersonLiveProps = {
  readonly personId: string;
};

/** Mounts the person's signal. Renders nothing. */
export function PersonLive({ personId }: PersonLiveProps) {
  usePersonLive(personId);
  return undefined;
}
