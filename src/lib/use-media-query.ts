"use client";

import { useSyncExternalStore } from "react";

/**
 * Whether a media query matches, kept up to date as the window changes. The
 * one hook for width checks in client components. Until the browser has
 * measured (on the server and in the first render) it answers true, the
 * laptop layout, so the server and the first browser render agree.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => true,
  );
}
