"use client";

import { useEffect, useRef, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { useLiveRefresh } from "@/lib/use-live-refresh";

/** The live dot: listening, or the channel is down and coming back. */
export type LiveState = "live" | "reconnecting";

/** A burst of bookings gives one refresh, not many (spec 0001). */
const SIGNAL_WAIT = 1500;

/**
 * Listens on the game's signal channel (spec 0006, AC-11) and reads the page
 * again with router.refresh() 1.5 seconds after a signal, when the channel
 * comes back after a drop, and when the tab gets focus again. The signal
 * carries no data: every privacy rule stays in the read.
 */
export function useGameLive(gameId: string): LiveState {
  const refresh = useLiveRefresh();
  const [state, setState] = useState<LiveState>("reconnecting");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dropped = useRef(false);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    const refreshSoon = (wait: number) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(refresh, wait);
    };

    const channel = supabase
      .channel(`game:${gameId}`, { config: { private: true } })
      .on("broadcast", { event: "changed" }, () => refreshSoon(SIGNAL_WAIT))
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          setState("live");
          if (dropped.current) {
            dropped.current = false;
            refreshSoon(0);
          }
          return;
        }
        if (
          status === "CHANNEL_ERROR" ||
          status === "TIMED_OUT" ||
          status === "CLOSED"
        ) {
          dropped.current = true;
          setState("reconnecting");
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
  }, [gameId, refresh]);

  return state;
}
