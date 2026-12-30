"use client";

import { useCallback, useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";

/**
 * A router.refresh() for live signals that never piles up. React shows no
 * refreshed page while a newer refresh is still pending, so refreshes
 * started faster than the server answers (a busy club, a slow server)
 * kept the screen from changing at all, and a save waited behind them.
 * Here only one refresh runs at a time; asking during one runs exactly one
 * more once it has painted, so the last signal is never lost.
 */
export function useLiveRefresh(): () => void {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const running = useRef(false);
  const again = useRef(false);

  const run = useCallback(() => {
    running.current = true;
    startTransition(() => router.refresh());
  }, [router]);

  useEffect(() => {
    if (pending) {
      return;
    }
    running.current = false;
    if (again.current) {
      again.current = false;
      run();
    }
  }, [pending, run]);

  return useCallback(() => {
    if (running.current) {
      again.current = true;
      return;
    }
    run();
  }, [run]);
}
