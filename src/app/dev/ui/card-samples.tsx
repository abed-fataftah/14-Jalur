import { useTranslations } from "next-intl";
import { PlayerCard } from "@/components/pitch/player-card";
import type { CardSize, CardSkin, CardState } from "@/lib/pitch/types";
import { GallerySection } from "./gallery-section";
import { SAMPLE_PHOTO, SAMPLE_PLAYERS } from "./sample-data";

const SKINS: readonly CardSkin[] = ["gold", "kit"];
const SIZES: readonly CardSize[] = ["full", "medium", "compact"];
const STATES: readonly CardState[] = [
  "default",
  "yours",
  "lifted",
  "pending",
  "failed",
];

/** Every PlayerCard skin, size and state, as drawn on the foundation board. */
export function CardSamples() {
  const t = useTranslations("gallery");
  const [first, second] = SAMPLE_PLAYERS;

  return (
    <div className="grid grid-cols-1 items-start gap-6">
      {SKINS.map((skin) => (
        <GallerySection key={skin} title={t(`sections.card.${skin}`)}>
          <div
            className="flex flex-wrap items-end gap-6"
            data-testid={`cards-${skin}`}
          >
            {SIZES.map((size) => (
              <PlayerCard
                key={size}
                skin={skin}
                size={size}
                state="default"
                name={first?.name ?? ""}
                spotRole={first?.spotRole}
                photoUrl={size === "full" ? undefined : SAMPLE_PHOTO}
                gamesPlayed={size === "full" ? undefined : 12}
                onSelect={undefined}
              />
            ))}
            <PlayerCard
              skin={skin}
              size="medium"
              state="default"
              name={second?.name ?? ""}
              spotRole={undefined}
              photoUrl={undefined}
              gamesPlayed={undefined}
              onSelect={undefined}
            />
          </div>
          <div
            className="flex flex-wrap items-end gap-6 rounded-md p-5 turf"
            data-testid={`states-${skin}`}
          >
            {STATES.map((state) => (
              <PlayerCard
                key={state}
                skin={skin}
                size="medium"
                state={state}
                name={first?.name ?? ""}
                spotRole={first?.spotRole}
                photoUrl={SAMPLE_PHOTO}
                gamesPlayed={undefined}
                onSelect={undefined}
              />
            ))}
          </div>
        </GallerySection>
      ))}
    </div>
  );
}
