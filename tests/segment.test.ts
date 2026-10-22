import { describe, expect, it } from "vitest";
import { checkSegments } from "../pipeline/lib/integrity.ts";
import { ARABIC_EDITION, getAyah, loadSurahText, splitWords } from "../pipeline/lib/quran.ts";
import { boldKeywords, chunkAyah, RULES, splitEnglish, splitEnglishByGloss } from "../pipeline/segment.ts";
import { stripMarkup } from "../src/remotion/markup.ts";
import type { Segment } from "../src/remotion/types.ts";
import { syntheticAlignment } from "./helpers.ts";

const arabic = loadSurahText(2, ARABIC_EDITION);
const english = loadSurahText(2, "en.sahih");

describe("chunkAyah", () => {
  const words = syntheticAlignment(2, 89, 92);

  it("keeps every chunk within the word limit and rejoins to the ayah", () => {
    for (let ayah = 89; ayah <= 92; ayah++) {
      const toks = words.filter((w) => w.ayah === ayah).map((w) => ({ ...w, spoken: true }));
      const chunks = chunkAyah(toks, getAyah(english, ayah).length);
      expect(chunks.map((c) => c.map((t) => t.text).join(" ")).join(" ")).toBe(getAyah(arabic, ayah));
      for (const c of chunks) expect(c.length).toBeLessThanOrEqual(RULES.maxWords);
    }
  });

  it("splits at a real pause", () => {
    const toks = words.filter((w) => w.ayah === 89).map((w) => ({ ...w, spoken: true }));
    const chunks = chunkAyah(toks, 0);
    // Synthetic pause after word 7 (index 6): first chunk must end there.
    expect(chunks[0].length).toBe(7);
  });

  it("keeps a waqf mark token with the word before it", () => {
    // Build a fake ayah from real words plus a standalone waqf mark (U+06DA) token.
    const base = words.filter((w) => w.ayah === 89).slice(0, 8).map((w) => ({ ...w, spoken: true }));
    const mark = { ...base[3], text: "\u06DA", spoken: false, mark: true, start: base[3].end, end: base[3].end };
    const toks = [...base.slice(0, 4), mark, ...base.slice(4)];
    const chunks = chunkAyah(toks, 0);
    expect(chunks[0][chunks[0].length - 1].text).toBe("\u06DA");
  });
});

describe("splitEnglish", () => {
  it("only groups words — rejoins exactly", () => {
    for (let ayah = 89; ayah <= 92; ayah++) {
      const text = getAyah(english, ayah);
      for (const n of [1, 2, 3, 4, 5]) {
        const parts = splitEnglish(text, Array(n).fill(1));
        expect(parts.length).toBe(n);
        expect(parts.join(" ")).toBe(text);
        for (const p of parts) expect(p.length).toBeGreaterThan(0);
      }
    }
  });

  it("prefers punctuation near the proportional point", () => {
    const parts = splitEnglish(getAyah(english, 89), [9, 7, 10]);
    expect(parts[0].endsWith("them -") || /[,;]$/.test(parts[0])).toBe(true);
  });
});

describe("boldKeywords", () => {
  it("never changes the words", () => {
    for (let ayah = 89; ayah <= 92; ayah++) {
      const text = getAyah(english, ayah);
      expect(stripMarkup(boldKeywords(text))).toBe(text);
    }
  });

  it("bolds Allah and skips function words", () => {
    const b = boldKeywords("a Book from Allah confirming that which was with them");
    expect(b).toContain("**Allah**");
    expect(b).not.toContain("**that**");
  });
});

describe("full segmentation of 2:89-92 (synthetic timings)", () => {
  it("passes the complete integrity check", async () => {
    const { chunkAyah: _c } = await import("../pipeline/segment.ts");
    const words = syntheticAlignment(2, 89, 92);
    const segs: Segment[] = [];
    for (let ayah = 89; ayah <= 92; ayah++) {
      const toks = words.filter((w) => w.ayah === ayah).map((w) => ({ ...w, spoken: true }));
      const enText = getAyah(english, ayah);
      const chunks = _c(toks, enText.length);
      const en = splitEnglish(enText, chunks.map((c) => c.length));
      chunks.forEach((c, k) => segs.push({ surah: 2, ayah, arabic: c.map((t) => t.text).join(" "), english: boldKeywords(en[k]), start: c[0].start, end: 0 }));
    }
    expect(checkSegments(segs, arabic, english, { requireComplete: true })).toEqual([]);
    expect(segs.length).toBeGreaterThan(4);
    expect(splitWords(segs[0].arabic).length).toBeLessThanOrEqual(9);
  });
});

describe("splitEnglishByGloss", () => {
  it("cuts where the glosses say, never changing words", () => {
    const en = getAyah(english, 89);
    const words = splitWords(en);
    // Glosses for two Arabic chunks: the second mentions "Allah" and "disbelievers".
    const out = splitEnglishByGloss(en, [["when", "came to them", "a Book"], ["Allah", "the disbelievers", "curse"]], [1, 1])!;
    expect(out.join(" ")).toBe(en);
    expect(out).toHaveLength(2);
    expect(splitWords(out[0]).length).toBeGreaterThan(0);
    expect(splitWords(out[1]).some((w) => /disbeliev/i.test(w))).toBe(true);
    expect(words.length).toBe(splitWords(out.join(" ")).length);
  });

  it("returns null when glosses match nothing", () => {
    expect(splitEnglishByGloss(getAyah(english, 89), [["zzz"], ["qqq"]], [1, 1])).toBeNull();
  });
});
