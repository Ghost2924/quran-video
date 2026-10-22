import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkSegments } from "../pipeline/lib/integrity.ts";
import {
  ARABIC_EDITION,
  getAyah,
  loadSurahText,
  splitAyahNumber,
  splitPrependedBasmala,
  splitWords,
  type CachedSurahText,
} from "../pipeline/lib/quran.ts";
import { sampleProps } from "../pipeline/still.ts";
import { parseBold, stripMarkup } from "../src/remotion/markup.ts";
import type { Segment } from "../src/remotion/types.ts";

const SURAH = 2;
const arabic = loadSurahText(SURAH, ARABIC_EDITION);
const english = loadSurahText(SURAH, "en.sahih");
const bytes = (s: string) => Buffer.from(s, "utf8");

// Independent reader for the Tanzil XML (regex, not the parser fetch-text uses).
function tanzilXmlAyahs(file: string, surah: number) {
  const xml = readFileSync(file, "utf8");
  const sura = new RegExp(`<sura index="${surah}"[^>]*>([\\s\\S]*?)</sura>`).exec(xml)![1];
  const unescape = (s: string) =>
    s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  return [...sura.matchAll(/<aya index="(\d+)" text="([^"]*)"/g)].map((m) => ({ ayah: Number(m[1]), text: unescape(m[2]) }));
}

describe("cached text equals its source byte-for-byte", () => {
  it.runIf(arabic.source.kind === "tanzil-file")("Arabic matches Tanzil XML", () => {
    const src = tanzilXmlAyahs(arabic.source.location, SURAH);
    expect(arabic.ayahs.length).toBe(src.length);
    arabic.ayahs.forEach((a, i) => {
      expect(a.ayah).toBe(src[i].ayah);
      expect(bytes(a.text).equals(bytes(src[i].text))).toBe(true);
    });
  });

  it.runIf(english.source.kind === "tanzil-file")("translation matches Tanzil text file", () => {
    const lines = readFileSync(english.source.location, "utf8").split("\n");
    const src = lines.filter((l) => l.startsWith(`${SURAH}|`)).map((l) => l.split("|").slice(2).join("|"));
    expect(english.ayahs.map((a) => a.text)).toEqual(src);
  });

  it("Tanzil XML keeps its copyright block and published checksum", () => {
    const file = "data/quran/source/quran-uthmani.xml";
    const xml = readFileSync(file);
    expect(xml.toString("utf8")).toContain("CHANGING IT IS NOT ALLOWED");
    expect(createHash("md5").update(xml).digest("hex")).toBe("6aae945d556a1b28cfe682c0ea5ab518");
  });
});

describe("basmala handling (alquran.cloud prepends it to ayah 1)", () => {
  it("splits it off without altering a single byte of the ayah", () => {
    const ayah1 = getAyah(arabic, 1);
    const fake: CachedSurahText = {
      ...arabic,
      bismillah: undefined,
      ayahs: [{ ayah: 1, text: `\uFEFF${arabic.bismillah} ${ayah1}` }],
    };
    splitPrependedBasmala(fake);
    expect(fake.bismillah).toBe(arabic.bismillah);
    expect(bytes(fake.ayahs[0].text).equals(bytes(ayah1))).toBe(true);
  });

  it("leaves Al-Fatihah and At-Tawbah alone", () => {
    for (const surah of [1, 9]) {
      const t: CachedSurahText = { ...arabic, surah, bismillah: undefined, ayahs: [{ ayah: 1, text: `${arabic.bismillah} x` }] };
      splitPrependedBasmala(t);
      expect(t.bismillah).toBeUndefined();
    }
  });
});

describe("segment integrity checker", () => {
  const ar = getAyah(arabic, 89);
  const en = getAyah(english, 89);
  const arW = splitWords(ar);
  const enW = splitWords(en);
  const seg = (a: [number, number], e: [number, number], english?: string): Segment => ({
    surah: 2,
    ayah: 89,
    arabic: arW.slice(...a).join(" "),
    english: english ?? enW.slice(...e).join(" "),
    start: 0,
    end: 1,
  });
  const full = [seg([0, 9], [0, 16]), seg([9, 16], [16, 30]), seg([16, arW.length], [30, enW.length])];

  it("passes a complete, in-order split", () => {
    expect(checkSegments(full, arabic, english, { requireComplete: true })).toEqual([]);
  });

  it("passes the Milestone 1 sample phrase", () => {
    expect(checkSegments(sampleProps().segments, arabic, english, { requireComplete: false })).toEqual([]);
  });

  it("rejects a changed diacritic", () => {
    const bad = { ...full[0], arabic: full[0].arabic.replace("\u064E", "\u064F") };
    expect(checkSegments([bad, ...full.slice(1)], arabic, english, { requireComplete: true })).not.toEqual([]);
  });

  it("rejects dropped, added or reworded English", () => {
    const dropped = seg([0, 9], [0, 16], enW.slice(0, 15).join(" "));
    expect(checkSegments([dropped, ...full.slice(1)], arabic, english, { requireComplete: true })).not.toEqual([]);
    const added = seg([0, 9], [0, 16], `${full[0].english} indeed`);
    expect(checkSegments([added, ...full.slice(1)], arabic, english, { requireComplete: true })).not.toEqual([]);
    const reworded = seg([0, 9], [0, 16], full[0].english.replace("Book", "Scripture"));
    expect(checkSegments([reworded], arabic, english, { requireComplete: false })).not.toEqual([]);
  });

  it("rejects skipped words between chunks", () => {
    expect(checkSegments([full[0], full[2]], arabic, english, { requireComplete: false })).not.toEqual([]);
  });

  it("accepts **bold** markup and ignores it for comparison", () => {
    const bolded = { ...full[0], english: full[0].english.replace("Book", "**Book**") };
    expect(checkSegments([bolded, ...full.slice(1)], arabic, english, { requireComplete: true })).toEqual([]);
  });
});

describe("bold markup", () => {
  it("round-trips", () => {
    const m = "**ALTHOUGH** BEFORE **THEY** USED TO **PRAY** FOR";
    expect(stripMarkup(m)).toBe("ALTHOUGH BEFORE THEY USED TO PRAY FOR");
    expect(parseBold(m).map((r) => r.text).join("")).toBe(stripMarkup(m));
    expect(parseBold(m).filter((r) => r.bold).map((r) => r.text)).toEqual(["ALTHOUGH", "THEY", "PRAY"]);
  });
});

describe("QPC ayah-number marker", () => {
  // Built from a real ayah so no Arabic is typed here: "<words>\u00A0<digits>".
  const words = getAyah(arabic, 89);
  const digits = "\u0668\u0669"; // ٨٩

  it("moves the trailing number into `end` and leaves the words byte-for-byte", () => {
    const r = splitAyahNumber(`${words}\u00A0${digits}`);
    expect(bytes(r.text)).toEqual(bytes(words));
    expect(r.end).toBe(digits);
    expect(splitAyahNumber(words)).toEqual({ text: words });
  });

  it("only allows the source marker, on the ayah's last phrase", () => {
    const withEnd: CachedSurahText = { ...arabic, ayahs: arabic.ayahs.map((a) => (a.ayah === 89 ? { ...a, end: digits } : a)) };
    const all = splitWords(words);
    const seg = (a: number, b: number, ayahEnd?: string): Segment => ({
      surah: SURAH, ayah: 89, arabic: all.slice(a, b).join(" "), english: getAyah(english, 89), start: 0, end: 1, ...(ayahEnd ? { ayahEnd } : {}),
    });
    const en = splitWords(getAyah(english, 89));
    const ok = [{ ...seg(0, 5), english: en.slice(0, 10).join(" ") }, { ...seg(5, all.length, digits), english: en.slice(10).join(" ") }];
    expect(checkSegments(ok, withEnd, english, { requireComplete: true })).toEqual([]);
    const wrongPlace = [{ ...ok[0], ayahEnd: digits }, { ...ok[1], ayahEnd: undefined }];
    expect(checkSegments(wrongPlace, withEnd, english, { requireComplete: true }).length).toBeGreaterThan(0);
    const wrongDigits = [ok[0], { ...ok[1], ayahEnd: "\u0661" }];
    expect(checkSegments(wrongDigits, withEnd, english, { requireComplete: true }).length).toBeGreaterThan(0);
  });
});
