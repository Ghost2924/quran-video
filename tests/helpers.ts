// Test-only helpers. Synthetic timings stand in for the aligner, which needs the MMS model.
import type { AlignedWord } from "../pipeline/align.ts";
import { ARABIC_EDITION, getAyah, loadSurahText, splitWords } from "../pipeline/lib/quran.ts";

/** Evenly timed words (0.45s each, 0.1s apart) with a 0.8s pause after every `pauseEvery`th word. */
export function syntheticAlignment(surah: number, from: number, to: number, pauseEvery = 7): AlignedWord[] {
  const arabic = loadSurahText(surah, ARABIC_EDITION);
  const out: AlignedWord[] = [];
  let t = 0.5;
  for (let ayah = from; ayah <= to; ayah++) {
    splitWords(getAyah(arabic, ayah)).forEach((text, wordIndex) => {
      out.push({ surah, ayah, wordIndex, text, start: t, end: t + 0.45, score: -0.3 });
      t += 0.55 + ((wordIndex + 1) % pauseEvery === 0 ? 0.8 : 0);
    });
    t += 1.2;
  }
  return out;
}
