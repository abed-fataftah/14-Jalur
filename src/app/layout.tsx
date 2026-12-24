import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { OfflineBanner } from "@/components/shell/offline-banner";
import { Toaster } from "@/components/toaster";
import { publicEnv } from "@/lib/env";
import { HTML_CLASS } from "./fonts";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("app");
  return {
    metadataBase: new URL(publicEnv.NEXT_PUBLIC_SITE_URL),
    title: { default: t("name"), template: `%s · ${t("name")}` },
    description: t("description"),
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "dark",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const locale = await getLocale();

  return (
    <html lang={locale} className={HTML_CLASS}>
      <body className="flex min-h-full flex-col">
        <NextIntlClientProvider>
          <OfflineBanner />
          {children}
          <Toaster />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
