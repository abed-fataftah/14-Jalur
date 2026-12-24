import { describe, expect, it } from "vitest";
import { isGalleryOn } from "@/lib/gallery";

// Spec 0003, AC-14. The browser tests run with the flag on, so the off cases
// are proven here.
describe("isGalleryOn", () => {
  it("is on only for the exact word on", () => {
    expect(isGalleryOn({ UI_GALLERY: "on" })).toBe(true);
  });

  it.each([undefined, "", "off", "ON", "true", "1", " on"])(
    "is off for %j",
    (value) => {
      expect(isGalleryOn({ UI_GALLERY: value })).toBe(false);
    },
  );
});
