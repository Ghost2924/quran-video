// Every visual decision lives here. Copy `defaultTheme`, change values, and register the
// copy in `themes` to restyle for a client (select it with "theme" in job.json).

export type AspectRatio = "16:9" | "9:16";

export interface FontFace {
  family: string;
  file: string; // relative to public/
  weight?: string;
}

export interface LayoutSpec {
  width: number;
  height: number;
  arabic: { centerY: number; fontSize: number; maxWidth: number };
  english: { fontSize: number; maxLines: number; maxWidth: number; gap: number };
  /** `top` overrides `margin` for the vertical position (to clear app UI such as the Reels/TikTok top bar). */
  surah: { align: "right" | "center"; margin: number; top?: number; glyphSize: number; labelSize: number };
  logo: { margin: number; height: number };
  /** "script": large "Ayah 73" near the bottom. "caps": small spaced "AYAH 73" in the surah-label font, under the badge. */
  ayahLabel: { centerY: number; wordSize: number; numberSize: number; style?: "script" | "caps" };
  /** Tighter phrase limits for this format; longer segments are split again at render time. */
  phrase?: { maxWords: number; maxEnglishChars: number };
  /**
   * Short intro (overrides motion.introMs): fade from black over `fadeMs`, surah name already in
   * place, first phrase on screen from frame 0. For feeds where viewers scroll past slow starts.
   */
  intro?: { fadeMs: number };
  /** Overrides theme.grade for this format. */
  grade?: Partial<Theme["grade"]>;
  /** Soft dark band behind the text (CSS background), so busy footage doesn't fight the words. */
  textBand?: string;
  /** Small username / handle text ("watermark" in job.json). `top` is a fraction of the height. */
  watermark: { top: number; align: "center" | "right"; margin: number; size: number; opacity: number };
}

export interface Theme {
  fonts: FontFace[];
  arabicFamily: string; // CSS font-family list for QPC Hafs text (the default)
  /** Font for Tanzil Uthmani text (jobs with arabicText "tanzil"). */
  tanzilArabicFamily: string;
  arabicMonochrome: boolean; // set automatically for the Amiri font, which ships coloured tashkeel
  /** Draw the source's ayah-number marker after the last phrase of each ayah. */
  showAyahMarker: boolean;
  englishFamily: string;
  surahGlyphFamily: string;
  ayahWordFamily: string;
  ayahNumberFamily: string;
  watermarkFamily: string;

  colors: { text: string; gold: string; background: string };
  textShadow: string;
  arabicLineHeight: number;
  englishLineHeight: number;
  englishWeights: { regular: number; bold: number };
  englishLetterSpacing: string;
  surahLabelPrefix: string; // "SURAH " → "SURAH AL-BAQARAH"

  grade: {
    overlayOpacity: number; // black overlay, 0-1
    vignette: string; // CSS radial-gradient
    saturate: number; // CSS saturate(), 1 = unchanged
  };

  motion: {
    phraseFadeInMs: number;
    phraseFadeOutMs: number;
    phraseDriftPx: number;
    ayahCrossfadeMs: number;
    footageCrossfadeMs: number;
    kenBurns: { from: number; to: number };
    introMs: number;
    outroMs: number;
  };

  layouts: Record<AspectRatio, LayoutSpec>;
}

export const defaultTheme: Theme = {
  fonts: [
    { family: "KFGQPC HAFS", file: "fonts/UthmanicHafs.woff2" },
    { family: "Amiri Quran", file: "fonts/AmiriQuran-Regular.woff2" },
    { family: "Open Sans", file: "fonts/OpenSans-Regular.woff2", weight: "400" },
    { family: "Open Sans", file: "fonts/OpenSans-Bold.woff2", weight: "700" },
    { family: "Great Vibes", file: "fonts/GreatVibes-Regular.woff2" },
    { family: "Cormorant Garamond", file: "fonts/CormorantGaramond-Light.woff2", weight: "300" },
    { family: "Surah Names", file: "fonts/SurahNames.woff2" },
    { family: "Montserrat", file: "fonts/Montserrat-Medium.woff2", weight: "500" },
  ],
  // KFGQPC Uthmanic Hafs is drawn for the King Fahd Complex (QPC) text from quran.com, and turns the
  // ayah number into the ornamented end-of-ayah sign. Amiri Quran is for the Tanzil encoding (KFGQPC
  // shows Tanzil's U+06DF silent-alef mark as a dotted circle).
  arabicFamily: '"KFGQPC HAFS", serif',
  tanzilArabicFamily: '"Amiri Quran", serif',
  // Amiri Quran ships coloured tashkeel; paint every palette entry in the text colour instead.
  arabicMonochrome: false,
  showAyahMarker: true,
  englishFamily: '"Open Sans", "Noto Sans", sans-serif',
  surahGlyphFamily: '"Surah Names"',
  ayahWordFamily: '"Great Vibes", cursive',
  ayahNumberFamily: '"Cormorant Garamond", serif',
  watermarkFamily: '"Montserrat", "Open Sans", sans-serif',

  colors: { text: "#FFFFFF", gold: "#D4B96A", background: "#000000" },
  textShadow: "0 2px 10px rgba(0,0,0,0.55), 0 0 2px rgba(0,0,0,0.35)",
  arabicLineHeight: 1.75,
  englishLineHeight: 1.35,
  englishWeights: { regular: 400, bold: 700 },
  englishLetterSpacing: "0.02em",
  surahLabelPrefix: "SURAH ",

  grade: {
    overlayOpacity: 0.5,
    vignette: "radial-gradient(ellipse at center, rgba(0,0,0,0) 45%, rgba(0,0,0,0.65) 100%)",
    saturate: 0.85,
  },

  motion: {
    phraseFadeInMs: 250,
    phraseFadeOutMs: 200,
    phraseDriftPx: 8,
    ayahCrossfadeMs: 400,
    footageCrossfadeMs: 1000,
    kenBurns: { from: 1.0, to: 1.08 },
    introMs: 1500,
    outroMs: 2000,
  },

  layouts: {
    "16:9": {
      width: 1920,
      height: 1080,
      arabic: { centerY: 0.45, fontSize: 92, maxWidth: 0.86 },
      english: { fontSize: 46, maxLines: 2, maxWidth: 0.8, gap: 8 },
      surah: { align: "right", margin: 60, glyphSize: 110, labelSize: 22 },
      logo: { margin: 60, height: 120 },
      ayahLabel: { centerY: 0.86, wordSize: 64, numberSize: 52 },
      watermark: { top: 0.94, align: "right", margin: 60, size: 24, opacity: 0.6 },
    },
    "9:16": {
      width: 1080,
      height: 1920,
      // Safe zone for Reels/TikTok: top ~14% is app header, right ~14% is the like/comment column,
      // bottom ~22% is caption + username. Text stays centred inside 72% of the width.
      arabic: { centerY: 0.44, fontSize: 80, maxWidth: 0.72 },
      english: { fontSize: 38, maxLines: 3, maxWidth: 0.7, gap: 14 },
      surah: { align: "center", margin: 60, top: 270, glyphSize: 96, labelSize: 22 },
      logo: { margin: 60, height: 90 },
      ayahLabel: { centerY: 0.238, wordSize: 0, numberSize: 18, style: "caps" },
      phrase: { maxWords: 5, maxEnglishChars: 60 },
      intro: { fadeMs: 300 },
      grade: { overlayOpacity: 0.6 },
      textBand: "linear-gradient(to bottom, rgba(0,0,0,0) 30%, rgba(0,0,0,0.35) 38%, rgba(0,0,0,0.35) 58%, rgba(0,0,0,0) 66%)",
      // Above the bottom fifth, which Reels/TikTok cover with the caption and username.
      watermark: { top: 0.74, align: "center", margin: 0, size: 26, opacity: 0.6 },
    },
  },
};

export const themes: Record<string, Theme> = {
  default: defaultTheme,
};

export const getTheme = (name = "default"): Theme => {
  const t = themes[name];
  if (!t) throw new Error(`Unknown theme "${name}". Available: ${Object.keys(themes).join(", ")}`);
  return t;
};
