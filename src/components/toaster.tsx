"use client";

import { Toaster as SonnerToaster } from "@/components/ui/sonner";
import { useMediaQuery } from "@/lib/use-media-query";

/** The app's one toast host: top centre on a phone, bottom right from 768 wide. */
export function Toaster() {
  const wide = useMediaQuery("(min-width: 768px)");

  return <SonnerToaster position={wide ? "bottom-right" : "top-center"} />;
}
