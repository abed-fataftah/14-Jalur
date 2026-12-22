import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { serverEnv } from "@/lib/env";
import { isGalleryOn } from "@/lib/gallery";

export const metadata: Metadata = { robots: { index: false, follow: false } };

// A page that always fails, so the browser tests can see the error screen and
// its Try again. Behind the same flag as the gallery.
export default async function ThrowSamplePage() {
  await connection();
  if (!isGalleryOn({ UI_GALLERY: serverEnv().UI_GALLERY })) {
    notFound();
  }
  throw new Error("Gallery sample error: this page always fails.");
}
