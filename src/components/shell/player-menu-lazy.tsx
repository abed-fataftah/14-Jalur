"use client";

import dynamic from "next/dynamic";

/**
 * The account menu in its own chunk. It loads only when a signed in player's
 * page draws it, so a visitor's first load of "/" stays in budget (AC-18).
 */
export const PlayerMenuLazy = dynamic(() =>
  import("./player-menu").then((module) => module.PlayerMenu),
);
