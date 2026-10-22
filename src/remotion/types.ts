import type { AspectRatio } from "../theme";

/** One on-screen phrase. Times are seconds on the output timeline. */
export interface Segment {
  /** Index into the job's passages (a surah can be recited twice, e.g. Al-Fatihah in each rak'ah). */
  passage?: number;
  surah: number;
  ayah: number;
  arabic: string; // exact substring of the source ayah
  english: string; // exact substring of the source translation, with optional **bold** markup
  /** On the ayah's last phrase only: the source's ayah-number marker (QPC text), drawn after the words. */
  ayahEnd?: string;
  start: number;
  end: number;
  /** Per Arabic token timings — only used by the sync-check preview to highlight words. */
  words?: Array<{ start: number; end: number }>;
}

export interface FootageClip {
  src: string; // relative to public/
  start: number;
  end: number;
  playbackRate?: number;
}

export interface RecitationProps {
  [key: string]: unknown; // Remotion props must be a plain record
  format: AspectRatio;
  theme: string;
  fps: number;
  durationSec: number;
  /** First surah (intro, thumbnail). */
  surah: { number: number; nameArabic: string; transliteration: string };
  /** Every surah in the video, for the badge when the recitation moves on. */
  surahs?: Record<number, { nameArabic: string; transliteration: string }>;
  segments: Segment[];
  footage: FootageClip[];
  audio?: string; // relative to public/
  /** When the recitation starts on the output timeline (after the intro). */
  audioStartSec?: number;
  logo?: string; // relative to public/
  /** One still picture (relative to public/) used instead of footage clips, with a slow zoom. */
  backgroundImage?: string;
  /** Small handle shown on the video, e.g. "@__mohammedamin__". */
  watermark?: string;
  /** Skip the intro animation (used for stills and thumbnails). */
  skipIntro?: boolean;
  /** Sync-check preview: highlight each Arabic word while it is recited. */
  highlightWords?: boolean;
  /** Arabic font: "hafs" (KFGQPC Uthmanic Hafs, for QPC text) or "amiri" (Amiri Quran, for Tanzil text). */
  arabicFont?: "hafs" | "amiri";
  /** Thumbnail layout: surah name large and centred above the phrase. */
  thumbnail?: boolean;
}

export const emptyProps: RecitationProps = {
  format: "16:9",
  theme: "default",
  fps: 30,
  durationSec: 10,
  surah: { number: 1, nameArabic: "", transliteration: "" },
  segments: [],
  footage: [],
};
