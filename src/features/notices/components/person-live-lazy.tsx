"use client";

import dynamic from "next/dynamic";

/**
 * The bell's live signal in its own chunk. It loads only for a signed in
 * player, so a visitor's first load of "/" stays in budget (spec 0003, AC-18).
 */
export const PersonLiveLazy = dynamic(
  () => import("./use-person-live").then((module) => module.PersonLive),
  { ssr: false },
);
