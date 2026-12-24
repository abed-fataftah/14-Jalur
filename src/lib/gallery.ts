/**
 * Whether the component gallery at /dev/ui is served. True only when
 * UI_GALLERY is exactly "on". Pure: the caller passes the settings in.
 */
export function isGalleryOn(env: {
  readonly UI_GALLERY: string | undefined;
}): boolean {
  return env.UI_GALLERY === "on";
}
