// Stage 1 — fetch verified Arabic (Uthmani) + translation text and cache it in data/quran/.
//
//   npm run fetch-text -- input/job.json
//   npm run fetch-text -- --surah 2 --translation en.sahih
//   npm run fetch-text -- --surah 2 --source tanzil-file     # offline: data/quran/source/*
//
// Sources:
//   alquran.cloud (default)  https://api.alquran.cloud/v1/surah/{s}/editions/quran-uthmani,{translation}
//   tanzil-file              data/quran/source/quran-uthmani.xml   (Tanzil XML download)
//                            data/quran/source/{translation}.txt    (Tanzil "sura|aya|text" download)
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import {
  ARABIC_EDITION,
  cachePath,
  CachedSurahText,
  DATA_DIR,
  GLOSS_EDITION,
  QPC_EDITION,
  splitAyahNumber,
  splitPrependedBasmala,
  TextSource,
} from "./lib/quran.ts";

const SOURCE_DIR = path.join(DATA_DIR, "source");

interface Args {
  surah: number;
  translation: string;
  source: TextSource["kind"];
}

async function parseArgs(argv: string[]): Promise<Args> {
  const args: Partial<Args> = { translation: "en.sahih", source: "alquran.cloud" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--surah") args.surah = Number(argv[++i]);
    else if (a === "--translation") args.translation = argv[++i];
    else if (a === "--source") args.source = argv[++i] as TextSource["kind"];
    else if (a.endsWith(".json")) {
      const job = JSON.parse(await readFile(a, "utf8"));
      args.surah = job.surah;
      args.translation = job.translation ?? args.translation;
    }
  }
  if (!args.surah || args.surah < 1 || args.surah > 114) throw new Error("Pass --surah N (1-114) or a job.json path");
  return args as Args;
}

// ---------- alquran.cloud ----------

async function fetchAlquranCloud(surah: number, translation: string): Promise<CachedSurahText[]> {
  const url = `https://api.alquran.cloud/v1/surah/${surah}/editions/${ARABIC_EDITION},${translation}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`alquran.cloud HTTP ${res.status} for ${url}`);
  const body = await res.json();
  if (body.code !== 200) throw new Error(`alquran.cloud error: ${JSON.stringify(body).slice(0, 200)}`);

  const fetchedAt = new Date().toISOString();
  return body.data.map((ed: any): CachedSurahText => {
    const edition: string = ed.edition.identifier;
    const ayahs = ed.ayahs.map((a: any) => ({ ayah: a.numberInSurah, text: a.text as string }));
    const out: CachedSurahText = {
      surah,
      edition,
      source: { kind: "alquran.cloud", location: url, fetchedAt },
      ayahs,
    };
    if (edition === ARABIC_EDITION) splitPrependedBasmala(out);
    return out;
  });
}

// ---------- quran.com (QPC Hafs text + word-by-word glosses) ----------

const QURAN_COM = "https://api.quran.com/api/v4";

async function getJson(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`quran.com HTTP ${res.status} for ${url}`);
  return res.json() as Promise<any>;
}

/**
 * QPC Hafs text of one surah. Each ayah's trailing number is moved, unchanged, into `end`; the
 * basmala shown before surahs is Al-Fatihah 1:1 of the same text (quran.com has no separate copy).
 */
export async function fetchQpc(surah: number): Promise<CachedSurahText> {
  const url = `${QURAN_COM}/quran/verses/qpc_hafs?chapter_number=${surah}`;
  const body = await getJson(url);
  const ayahs = body.verses.map((v: any) => ({ ayah: Number(v.verse_key.split(":")[1]), ...splitAyahNumber(v.text_qpc_hafs as string) }));
  const out: CachedSurahText = { surah, edition: QPC_EDITION, source: { kind: "quran.com", location: url, fetchedAt: new Date().toISOString() }, ayahs };
  if (surah !== 1 && surah !== 9) {
    const b = await getJson(`${QURAN_COM}/quran/verses/qpc_hafs?verse_key=1:1`);
    out.bismillah = splitAyahNumber(b.verses[0].text_qpc_hafs).text;
    out.source.note = "bismillah = Al-Fatihah 1:1 (same edition)";
  }
  return out;
}

/** Word-by-word English glosses, one per QPC word. Only kept for ayahs whose words rejoin to the QPC text. */
export async function fetchGlosses(surah: number, qpc: CachedSurahText): Promise<CachedSurahText> {
  const url = `${QURAN_COM}/verses/by_chapter/${surah}?words=true&word_fields=text_qpc_hafs&per_page=300`;
  const body = await getJson(url);
  const ayahs = body.verses.flatMap((v: any) => {
    const words = v.words.filter((w: any) => w.char_type_name === "word");
    const text = qpc.ayahs.find((a) => a.ayah === v.verse_number)?.text;
    if (words.map((w: any) => w.text_qpc_hafs).join(" ") !== text) return [];
    return [{ ayah: v.verse_number, text: "", words: words.map((w: any) => String(w.translation?.text ?? "")) }];
  });
  return { surah, edition: GLOSS_EDITION, source: { kind: "quran.com", location: url, fetchedAt: new Date().toISOString(), note: "glosses: used to cut the translation, never shown" }, ayahs };
}

// ---------- Tanzil files ----------

async function mirrorInfo(): Promise<Record<string, Partial<TextSource>>> {
  // Provenance notes for files that came from mirrors rather than tanzil.net directly.
  return JSON.parse(await readFile(path.join(SOURCE_DIR, "MIRRORS.json"), "utf8").catch(() => "{}"));
}

/** Arabic for the given surahs (or all) from the Tanzil XML download. */
async function readTanzilArabic(surahs: number[] | "all"): Promise<CachedSurahText[]> {
  const fetchedAt = new Date().toISOString();
  const xmlFile = path.join(SOURCE_DIR, "quran-uthmani.xml");
  const xml = await readFile(xmlFile, "utf8");
  // Attribute values must come through untouched: no trimming, no entity games, no number coercion.
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    trimValues: false,
    parseAttributeValue: false,
    processEntities: true,
    isArray: (name) => name === "sura" || name === "aya",
  });
  const version = /Tanzil Quran Text \(([^)]+)\)/.exec(xml)?.[1] ?? "unknown version";
  const info = (await mirrorInfo())["quran-uthmani.xml"];
  const all: any[] = parser.parse(xml).quran.sura;
  const wanted =
    surahs === "all"
      ? all
      : surahs.map((n) => {
          const found = all.find((s) => Number(s.index) === n);
          if (!found) throw new Error(`Surah ${n} missing from ${xmlFile}`);
          return found;
        });
  return wanted.map((sura) => ({
    surah: Number(sura.index),
    edition: ARABIC_EDITION,
    source: { kind: "tanzil-file" as const, location: path.relative(process.cwd(), xmlFile), fetchedAt, note: `Tanzil ${version}`, ...info },
    bismillah: sura.aya[0].bismillah,
    ayahs: sura.aya.map((a: any) => ({ ayah: Number(a.index), text: a.text as string })),
  }));
}

async function readTanzilFiles(surah: number, translation: string): Promise<CachedSurahText[]> {
  const fetchedAt = new Date().toISOString();
  const out: CachedSurahText[] = await readTanzilArabic([surah]);

  const txtFile = path.join(SOURCE_DIR, `${translation}.txt`);
  const lines = (await readFile(txtFile, "utf8")).split("\n");
  const ayahs = lines
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => l.replace(/\r$/, "").split("|"))
    .filter(([s]) => Number(s) === surah)
    // Text may itself contain "|" — rejoin everything after the second field.
    .map(([, a, ...rest]) => ({ ayah: Number(a), text: rest.join("|") }));
  if (!ayahs.length) throw new Error(`Surah ${surah} missing from ${txtFile}`);
  out.push({
    surah,
    edition: translation,
    source: { kind: "tanzil-file", location: path.relative(process.cwd(), txtFile), fetchedAt, ...(await mirrorInfo())[`${translation}.txt`] },
    ayahs,
  });
  return out;
}

/**
 * Make sure all 114 surahs of Arabic are cached (passage detection searches the whole Quran).
 * One request to alquran.cloud; falls back to the bundled Tanzil XML when offline.
 */
export async function ensureAllArabic(): Promise<void> {
  const missing = Array.from({ length: 114 }, (_, i) => i + 1).filter((n) => !existsSync(cachePath(n, ARABIC_EDITION)));
  if (!missing.length) return;
  let texts: CachedSurahText[];
  try {
    const url = `https://api.alquran.cloud/v1/quran/${ARABIC_EDITION}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body: any = await res.json();
    const fetchedAt = new Date().toISOString();
    texts = body.data.surahs.map((s: any) => {
      const t: CachedSurahText = {
        surah: s.number,
        edition: ARABIC_EDITION,
        source: { kind: "alquran.cloud", location: url, fetchedAt },
        ayahs: s.ayahs.map((a: any) => ({ ayah: a.numberInSurah, text: a.text as string })),
      };
      splitPrependedBasmala(t);
      return t;
    });
  } catch {
    texts = await readTanzilArabic("all");
  }
  await mkdir(path.join(DATA_DIR, "text"), { recursive: true });
  for (const t of texts) if (missing.includes(t.surah)) await writeFile(cachePath(t.surah, t.edition), JSON.stringify(t, null, 1) + "\n");
}

/** Fetch and cache one surah (Arabic + translation, plus QPC text and glosses when online). */
export async function fetchText(surah: number, translation: string, source: TextSource["kind"] = "alquran.cloud") {
  const texts = source === "tanzil-file" ? await readTanzilFiles(surah, translation) : await fetchAlquranCloud(surah, translation);
  if (source !== "tanzil-file") {
    const qpc = await fetchQpc(surah);
    texts.push(qpc, await fetchGlosses(surah, qpc));
  }
  await mkdir(path.join(DATA_DIR, "text"), { recursive: true });
  for (const t of texts) {
    const file = cachePath(t.surah, t.edition);
    await writeFile(file, JSON.stringify(t, null, 1) + "\n");
    const flag = t.source.mirror ? "  [MIRROR — re-fetch from alquran.cloud before delivery]" : "";
    console.log(`${path.relative(process.cwd(), file)}  ${t.ayahs.length} ayahs  (${t.source.kind})${flag}`);
  }
  return texts;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  parseArgs(process.argv.slice(2))
    .then((args) => fetchText(args.surah, args.translation, args.source))
    .catch((err) => {
      console.error(err.cause ? `${err.message}: ${err.cause.message ?? err.cause}` : (err.message ?? err));
      process.exit(1);
    });
}
