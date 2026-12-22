import { Big_Shoulders, Figtree } from "next/font/google";
import { cn } from "cn";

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

/** The classes for <html>: both font variables and the one theme, dark. */
export const HTML_CLASS = cn(
  displayFace.variable,
  bodyFace.variable,
  "dark h-full antialiased",
);
