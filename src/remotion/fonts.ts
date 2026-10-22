import { loadFont } from "@remotion/fonts";
import { staticFile } from "remotion";
import type { Theme } from "../theme";

// Keep each font's promise, so a later caller waits for a load that is still in flight.
const loading = new Map<string, Promise<void>>();

/** Load every theme font from public/fonts/ (never from a CDN). */
export const loadThemeFonts = (theme: Theme) =>
  Promise.all(
    theme.fonts.map((f) => {
      const key = `${f.family}|${f.file}|${f.weight ?? ""}`;
      if (!loading.has(key)) loading.set(key, loadFont({ family: f.family, url: staticFile(f.file), weight: f.weight }));
      return loading.get(key)!;
    }),
  );
