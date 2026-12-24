"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Pitch } from "@/components/pitch/pitch";
import { GallerySection } from "./gallery-section";
import {
  SAMPLE_ELEVEN_SPOTS,
  SAMPLE_LINEUP_SPOTS,
  SAMPLE_SEVEN_SPOTS,
} from "./sample-data";

/** The pitch in both modes, flat and tilted, with sample spots. */
export function PitchSamples() {
  const t = useTranslations("gallery.sections.pitch");
  const [target, setTarget] = useState<number | undefined>(undefined);
  const [picked, setPicked] = useState<number | undefined>(undefined);

  return (
    <div className="grid grid-cols-1 items-start gap-6">
      <GallerySection title={t("tilted")}>
        <p className="text-text-muted type-small" aria-live="polite">
          {picked === undefined ? t("hint") : t("pickedCard", { slot: picked })}
        </p>
        <div data-testid="pitch-tilted">
          <Pitch
            mode="two-sides"
            tilted
            skin="gold"
            formation="2-3-1"
            playersPerSide={7}
            positionsMatter
            spots={SAMPLE_SEVEN_SPOTS}
            selectedSlotNo={target}
            onPickSpot={(slotNo) =>
              setTarget((current) => (current === slotNo ? undefined : slotNo))
            }
            onPickCard={setPicked}
          />
        </div>
      </GallerySection>
      <GallerySection title={t("flat")}>
        <div data-testid="pitch-flat">
          <Pitch
            mode="two-sides"
            tilted={false}
            skin="gold"
            formation="4-2-3-1"
            playersPerSide={11}
            positionsMatter={false}
            spots={SAMPLE_ELEVEN_SPOTS}
            selectedSlotNo={undefined}
            onPickSpot={() => undefined}
            onPickCard={undefined}
          />
        </div>
      </GallerySection>
      <GallerySection title={t("oneTeam")}>
        <div data-testid="pitch-one-team">
          <Pitch
            mode="one-team"
            tilted={false}
            skin="kit"
            formation="4-3-3"
            playersPerSide={11}
            positionsMatter
            spots={SAMPLE_LINEUP_SPOTS}
            selectedSlotNo={undefined}
            onPickSpot={undefined}
            onPickCard={undefined}
          />
        </div>
      </GallerySection>
    </div>
  );
}
