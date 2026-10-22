// Verified Quran text: types, cache paths and loaders.
// HARD RULE: ayah strings are stored and returned exactly as the source gave them.
// Nothing in this project may generate, edit or "correct" them.
import { readFileSync } from "node:fs";
import path from "node:path";

export const DATA_DIR = path.resolve("data/quran");
/** Tanzil Uthmani (alquran.cloud). Used for passage detection, and for display in "tanzil" jobs. */
export const ARABIC_EDITION = "quran-uthmani";
/** King Fahd Complex (QPC) Hafs text from quran.com — drawn with the KFGQPC Uthmanic Hafs font. */
export const QPC_EDITION = "quran-qpc-hafs";
/** Word-by-word English glosses (quran.com). Never displayed: only used to decide where to cut the translation. */
export const GLOSS_EDITION = "wbw-en";

export type ArabicText = "qpc-hafs" | "tanzil";
/** The Arabic edition shown on screen for a job (default: QPC Hafs). */
export const displayEdition = (job: { arabicText?: ArabicText }) => (job.arabicText === "tanzil" ? ARABIC_EDITION : QPC_EDITION);

export interface TextSource {
  kind: "alquran.cloud" | "tanzil-file" | "quran.com";
  location: string;
  fetchedAt: string;
  /** True when the text came from a third-party mirror rather than the canonical source. */
  mirror?: boolean;
  note?: string;
}

export interface CachedSurahText {
  surah: number;
  edition: string;
  source: TextSource;
  /** Basmala as given by the source, kept separate from ayah 1 (absent for surah 1 and 9). */
  bismillah?: string;
  /**
   * `end`: the ayah-number marker exactly as the source wrote it after the ayah (QPC text only,
   * e.g. "١٠"), moved out of `text` so that `text` holds only the ayah's words.
   * `words`: word-by-word glosses (GLOSS_EDITION only).
   */
  ayahs: Array<{ ayah: number; text: string; end?: string; words?: string[] }>;
}

export interface ChapterMeta {
  number: number;
  nameArabic: string;
  transliteration: string;
  englishMeaning: string;
  revelationType: string;
  ayahCount: number;
}

export const cachePath = (surah: number, edition: string) =>
  path.join(DATA_DIR, "text", `${String(surah).padStart(3, "0")}.${edition}.json`);

export function loadSurahText(surah: number, edition: string): CachedSurahText {
  const file = cachePath(surah, edition);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`No cached text at ${file}. Run: npm run fetch-text -- --surah ${surah} --translation ${edition}`);
  }
}

export function loadChapters(): ChapterMeta[] {
  return JSON.parse(readFileSync(path.join(DATA_DIR, "chapters.json"), "utf8"));
}

/** "Al-Fatihah 1–7, Al-Ikhlas 1–4" */
export function describePassages(passages: Array<{ surah: number; ayahStart: number; ayahEnd: number }>): string {
  const chapters = loadChapters();
  return passages
    .map((p) => `${chapters.find((c) => c.number === p.surah)?.transliteration ?? `Surah ${p.surah}`} ${p.ayahStart}\u2013${p.ayahEnd}`)
    .join(", ");
}

export function getAyah(text: CachedSurahText, ayah: number): string {
  const found = text.ayahs.find((a) => a.ayah === ayah);
  if (!found) throw new Error(`Ayah ${text.surah}:${ayah} not in ${text.edition} cache`);
  return found.text;
}

export function getAyahEnd(text: CachedSurahText, ayah: number): string | undefined {
  return text.ayahs.find((a) => a.ayah === ayah)?.end;
}

/**
 * quran.com writes each QPC ayah as its words followed by a no-break space and the ayah number
 * ("<words>\u00A0<Arabic-Indic digits>"). Split that marker off, unchanged, into `end`.
 */
export function splitAyahNumber(text: string): { text: string; end?: string } {
  const m = /^(.*)\u00A0([\u0660-\u0669]+)$/s.exec(text);
  return m ? { text: m[1], end: m[2] } : { text };
}

/** Display words of an ayah. Splitting on single spaces is lossless: words.join(" ") === ayah. */
export const splitWords = (ayahText: string) => ayahText.split(" ");

const BOM = "\uFEFF";

/**
 * alquran.cloud prepends the basmala (and sometimes a BOM) to ayah 1 of every surah
 * except 1 and 9. The basmala is not part of that ayah, so it is moved — unchanged —
 * into `bismillah`. The ayah text that remains is still an exact substring of the source.
 */
export function splitPrependedBasmala(t: CachedSurahText) {
  const first = t.ayahs[0];
  if (first.text.startsWith(BOM)) first.text = first.text.slice(BOM.length);
  if (t.surah === 1 || t.surah === 9) return;
  // Identify the leading four words as the basmala by their consonant skeleton; the words
  // themselves are kept exactly as the source wrote them.
  const words = first.text.split(" ");
  if (words.length > 4 && isBasmala(words.slice(0, 4).join(" "))) {
    t.bismillah = words.slice(0, 4).join(" ");
    first.text = words.slice(4).join(" ");
  }
}

const ARABIC_MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
const skeleton = (s: string) => s.replace(ARABIC_MARKS, "").replace(/\u0671/g, "\u0627");
// Consonant skeleton of "bismi-llahi-r-rahmani-r-rahim" (diacritics stripped, wasla → alef).
const BASMALA_SKELETON = "\u0628\u0633\u0645 \u0627\u0644\u0644\u0647 \u0627\u0644\u0631\u062D\u0645\u0646 \u0627\u0644\u0631\u062D\u064A\u0645";
const isBasmala = (s: string) => skeleton(s) === BASMALA_SKELETON;
