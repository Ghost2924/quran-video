// Text-integrity checks shared by the test suite and the pipeline (run before every render).
import type { Segment } from "../../src/remotion/types.ts";
import { stripMarkup } from "../../src/remotion/markup.ts";
import { ARABIC_EDITION, getAyah, loadSurahText, splitWords, type CachedSurahText } from "./quran.ts";

export interface IntegrityOptions {
  /** Every ayah's segments must rejoin (with single spaces) to the full source string. */
  requireComplete: boolean;
}

/**
 * Returns a list of problems (empty = pass). Checks, byte-for-byte:
 *  - each segment's Arabic is a run of whole words from its source ayah, in order, with no gaps;
 *  - each segment's English (markup stripped) is the same for the translation;
 *  - optionally, the runs cover the whole ayah.
 */
export function checkSegments(
  segments: Segment[],
  arabic: CachedSurahText,
  english: CachedSurahText,
  opts: IntegrityOptions,
): string[] {
  const problems: string[] = [];
  const byAyah = new Map<number, Segment[]>();
  for (const s of segments) byAyah.set(s.ayah, [...(byAyah.get(s.ayah) ?? []), s]);

  for (const [ayah, segs] of byAyah) {
    // The ayah-number marker may only follow the ayah's last phrase, exactly as the source wrote it.
    segs.forEach((seg, k) => {
      if (seg.ayahEnd === undefined) return;
      const end = arabic.ayahs.find((a) => a.ayah === ayah)?.end;
      if (seg.ayahEnd !== end || k !== segs.length - 1) problems.push(`Arabic ${arabic.surah}:${ayah} ayah marker "${seg.ayahEnd}" does not match the source`);
    });
    for (const [label, source, pick] of [
      ["Arabic", arabic, (s: Segment) => s.arabic],
      ["English", english, (s: Segment) => stripMarkup(s.english)],
    ] as const) {
      const words = splitWords(getAyah(source, ayah));
      let cursor = -1;
      for (const seg of segs) {
        const chunk = splitWords(pick(seg));
        const at = findRun(words, chunk, cursor < 0 ? 0 : cursor);
        if (at < 0) {
          problems.push(`${label} ${arabic.surah}:${ayah} chunk is not an exact run of source words: "${pick(seg)}"`);
          break;
        }
        if (cursor >= 0 && at !== cursor) {
          problems.push(`${label} ${arabic.surah}:${ayah} chunks skip source words before "${pick(seg)}"`);
        }
        cursor = at + chunk.length;
      }
      if (opts.requireComplete) {
        const joined = segs.map(pick).join(" ");
        if (Buffer.compare(Buffer.from(joined, "utf8"), Buffer.from(words.join(" "), "utf8")) !== 0) {
          problems.push(`${label} ${arabic.surah}:${ayah} chunks do not rejoin to the source string`);
        }
      }
    }
  }
  return problems;
}

/** Index where `run` appears as consecutive whole words in `words` (searching from `from`), or -1. */
function findRun(words: string[], run: string[], from: number): number {
  if (run.length === 0 || run.some((w) => w === "")) return -1;
  for (let i = from; i + run.length <= words.length; i++) {
    if (run.every((w, j) => words[i + j] === w)) return i;
  }
  return -1;
}

/** checkSegments for a multi-passage video: groups segments by passage and loads each surah's text. */
export function checkAllSegments(segments: Segment[], translation: string, opts: IntegrityOptions, arabicEdition = ARABIC_EDITION): string[] {
  // Group by passage (a surah may be recited twice), then check each group against its surah.
  const groups = new Map<string, Segment[]>();
  for (const s of segments) {
    const key = `${s.passage ?? 0}|${s.surah}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.values()].flatMap((segs) =>
    checkSegments(segs, loadSurahText(segs[0].surah, arabicEdition), loadSurahText(segs[0].surah, translation), opts),
  );
}
