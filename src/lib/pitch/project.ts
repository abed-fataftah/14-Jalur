export type Tilt = {
  readonly perspectivePx: number;
  readonly angleDeg: number;
};

/** The tilt of the player game page from 1024 wide: perspective(1400px) rotateX(20deg). */
export const DEFAULT_TILT: Tilt = { perspectivePx: 1400, angleDeg: 20 };

/**
 * Where a point on a tilted pitch appears on screen, so a flat card can sit on
 * it. Takes the point in percent of the plane and the plane's size, and gives
 * the offset in pixels from the plane's centre and the card's scale (about
 * 0.92 at the far end to 1.10 at the near end on a 480 by 740 plane).
 */
export function projectSpot(
  position: { readonly xPct: number; readonly yPct: number },
  plane: { readonly width: number; readonly height: number },
  tilt: Tilt = DEFAULT_TILT,
): { readonly xPx: number; readonly yPx: number; readonly scale: number } {
  const angle = (tilt.angleDeg * Math.PI) / 180;
  const x = (position.xPct / 100 - 0.5) * plane.width;
  const y = (position.yPct / 100 - 0.5) * plane.height;
  const z = y * Math.sin(angle);
  const scale = tilt.perspectivePx / (tilt.perspectivePx - z);
  return { xPx: x * scale, yPx: y * Math.cos(angle) * scale, scale };
}
