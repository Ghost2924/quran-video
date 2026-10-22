import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCorpus, detectPassages, matchKey, type CorpusAyah } from "../pipeline/lib/match.ts";

// Whole Quran from the Tanzil XML (the mirror shipped in data/quran/source).
const xml = readFileSync("data/quran/source/quran-uthmani.xml", "utf8");
const ayahs: CorpusAyah[] = [];
for (const s of xml.matchAll(/<sura index="(\d+)"[^>]*>([\s\S]*?)<\/sura>/g)) {
  for (const a of s[2].matchAll(/<aya index="(\d+)" text="([^"]*)"/g)) ayahs.push({ surah: Number(s[1]), ayah: Number(a[1]), text: a[2] });
}
const corpus = buildCorpus(ayahs);
const text = (surah: number, from: number, to: number) =>
  ayahs.filter((a) => a.surah === surah && a.ayah >= from && a.ayah <= to).map((a) => a.text).join(" ");
const BASMALA = text(1, 1, 1);
// Plain-spelling isti'adha as a speech recognizer would write it.
const ISTIADHA = "\u0623\u0639\u0648\u0630 \u0628\u0627\u0644\u0644\u0647 \u0645\u0646 \u0627\u0644\u0634\u064A\u0637\u0627\u0646 \u0627\u0644\u0631\u062C\u064A\u0645";

/** Deterministic "speech recognition" noise: drop ~10% of words, garble ~5%. */
function noisy(s: string, seed = 1) {
  let h = seed;
  const rnd = () => ((h = (h * 1103515245 + 12345) >>> 0) % 1000) / 1000;
  return s
    .split(" ")
    .flatMap((w) => {
      const r = rnd();
      if (r < 0.1) return [];
      if (r < 0.15) return ["\u0643\u0644\u0645\u0629"]; // a wrong word
      return [w];
    })
    .join(" ");
}

describe("matchKey", () => {
  it("makes Uthmani and plain spelling agree", () => {
    expect(matchKey("\u0671\u0644\u0631\u0651\u064E\u062D\u0652\u0645\u064E\u0670\u0646\u0650")).toBe(matchKey("\u0627\u0644\u0631\u062D\u0645\u0646")); // ar-rahman
    expect(matchKey("\u062C\u064E\u0622\u0621\u064E\u0647\u064F\u0645\u0652")).toBe(matchKey("\u062C\u0627\u0621\u0647\u0645")); // ja'ahum
  });
});

describe("matchKey (spelling variants)", () => {
  it("agrees on Uthmani vs plain spelling of al-layl and duhaha", () => {
    const shams = ayahs.filter((a) => a.surah === 91);
    const layl = shams[3].text.split(" ")[0]; // 91:4 first word
    const duha = shams[0].text.split(" ")[1]; // 91:1 second word
    expect(matchKey(layl)).toBe(matchKey("\u0648\u0627\u0644\u0644\u064A\u0644"));
    expect(matchKey(duha)).toBe(matchKey("\u0648\u0636\u062D\u0627\u0647\u0627"));
  });
});

describe("detectPassages", () => {
  it("finds a single passage", () => {
    const d = detectPassages(noisy(text(2, 89, 92)), corpus);
    expect(d.passages).toEqual([{ surah: 2, ayahStart: 89, ayahEnd: 92, basmala: false }]);
    expect(d.istiadha).toBe(false);
  });

  it("finds Al-Fatihah + Al-Ikhlas + Al-Falaq with isti'adha and basmalas", () => {
    const t = [ISTIADHA, text(1, 1, 7), BASMALA, text(112, 1, 4), BASMALA, text(113, 1, 5)].join(" ");
    const d = detectPassages(noisy(t, 7), corpus);
    expect(d.istiadha).toBe(true);
    expect(d.passages).toEqual([
      { surah: 1, ayahStart: 1, ayahEnd: 7, basmala: false },
      { surah: 112, ayahStart: 1, ayahEnd: 4, basmala: true },
      { surah: 113, ayahStart: 1, ayahEnd: 5, basmala: true },
    ]);
    expect(d.coverage).toBeGreaterThan(0.7);
  });

  it("handles a passage that jumps between surahs out of order", () => {
    const t = [BASMALA, text(36, 1, 12), BASMALA, text(67, 1, 5)].join(" ");
    const d = detectPassages(noisy(t, 3), corpus);
    expect(d.passages.map((p) => [p.surah, p.ayahStart, p.ayahEnd])).toEqual([
      [36, 1, 12],
      [67, 1, 5],
    ]);
  });

  it("merges a repeated ayah into one passage", () => {
    const t = [text(55, 1, 13), text(55, 13, 13), text(55, 14, 16)].join(" ");
    const d = detectPassages(t, corpus);
    expect(d.passages).toEqual([{ surah: 55, ayahStart: 1, ayahEnd: 16, basmala: false }]);
  });

  it("finds every passage of a real Isha prayer transcript (garbled edge ayahs included)", () => {
    const t = JSON.parse(readFileSync("tests/fixtures/isha-transcript.json", "utf8")).text;
    const d = detectPassages(t, corpus);
    expect(d.passages.map((p) => [p.surah, p.ayahStart, p.ayahEnd])).toEqual([
      [1, 2, 7],
      [66, 9, 12],
      [1, 2, 7],
      [91, 1, 15],
    ]);
  });

  it("returns nothing for non-Quran speech", () => {
    const d = detectPassages("\u0645\u0631\u062D\u0628\u0627 \u0643\u064A\u0641 \u062D\u0627\u0644\u0643 \u0627\u0644\u064A\u0648\u0645 \u064A\u0627 \u0635\u062F\u064A\u0642\u064A", corpus);
    expect(d.passages).toEqual([]);
  });
});
