// Output-timeline constants shared by footage planning and rendering.
import type { AspectRatio, Theme } from "../../src/theme.ts";

/** Seconds of intro (fade from black + surah name settling into its corner) before the audio starts. */
export const leadInSec = (theme: Theme, format: AspectRatio = "16:9") => {
  const short = theme.layouts[format].intro;
  return short ? short.fadeMs / 1000 : theme.motion.introMs / 1000 + 0.8;
};
/** Seconds after the audio ends (the outro fade overlaps the audio fade-out). */
export const TAIL_SEC = 1.0;

export const totalSec = (theme: Theme, audioDuration: number, format: AspectRatio = "16:9") => leadInSec(theme, format) + audioDuration + TAIL_SEC;
