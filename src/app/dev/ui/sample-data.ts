import type { SpotRole } from "@/lib/pitch/types";

// Sample data for the /dev/ui gallery only. Made up names, never real people.
// This file is outside the literal text lint rule on purpose (spec 0003, AC-17).

export type SamplePlayer = {
  readonly name: string;
  readonly spotRole: SpotRole;
  readonly paid: boolean;
};

export const SAMPLE_PLAYERS: readonly SamplePlayer[] = [
  { name: "Danial", spotRole: "forward", paid: true },
  { name: "Aiman", spotRole: "midfielder", paid: false },
  { name: "Hafiz", spotRole: "keeper", paid: true },
];
