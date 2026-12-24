import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { serverEnv } from "@/lib/env";
import { isGalleryOn } from "@/lib/gallery";
import { BaseComponents } from "./base-components";
import { CardSamples } from "./card-samples";
import { PitchSamples } from "./pitch-samples";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("gallery");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// The component gallery. Off unless UI_GALLERY is "on", read on each request
// (never fixed at build time). Nothing in the app links here.
export default async function GalleryPage() {
  await connection();
  if (!isGalleryOn({ UI_GALLERY: serverEnv().UI_GALLERY })) {
    notFound();
  }
  const t = await getTranslations("gallery");

  return (
    <main
      id="main"
      tabIndex={-1}
      className="mx-auto flex w-full max-w-(--j-content-max) flex-col gap-6 px-(--j-gutter-phone) py-8 md:px-(--j-gutter-laptop)"
    >
      <header className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">{t("title")}</h1>
        <p className="max-w-prose text-text-muted">{t("body")}</p>
      </header>
      <BaseComponents />
      <CardSamples />
      <PitchSamples />
    </main>
  );
}
