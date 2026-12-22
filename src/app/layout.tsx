import type { Metadata, Viewport } from "next";
import { Big_Shoulders, Figtree } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { cn } from "cn";
import { Toaster } from "@/components/toaster";
import { publicEnv } from "@/lib/env";
import "./globals.css";

// The display face: one variable font with an optical size axis. The app uses
// weights 800 and 900 and the Display cut ("opsz" 72, set in globals.css).
const displayFace = Big_Shoulders({
  weight: "variable",
  axes: ["opsz"],
  subsets: ["latin"],
  display: "swap",
  variable: "--font-display-face",
});

const bodyFace = Figtree({
  weight: ["400", "500", "600"],
  subsets: ["latin"],
  display: "swap",
  variable: "--font-body-face",
});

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
    <html
      lang={locale}
      className={cn(
        displayFace.variable,
        bodyFace.variable,
        "dark h-full antialiased",
      )}
    >
      <body className="flex min-h-full flex-col">
        <NextIntlClientProvider>
          {children}
          <Toaster />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
