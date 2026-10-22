// Milestone 1: render a still frame of the static layout for both aspect ratios.
//
//   npm run still                    # 2:89, first phrase
//   npm run still -- --frame 45 --theme <name>
//
// The phrase is chosen by word ranges into the cached source text, never typed by hand.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import { checkSegments } from "./lib/integrity.ts";
import { getAyah, loadChapters, loadSurahText, splitWords, ARABIC_EDITION } from "./lib/quran.ts";
import type { RecitationProps, Segment } from "../src/remotion/types.ts";

const SAMPLE = {
  surah: 2,
  ayah: 89,
  translation: "en.sahih",
  arabicWords: [0, 9] as const, // [start, end) word indices
  englishWords: [0, 16] as const,
  boldEnglish: [3, 7, 9, 10], // came, Book, Allah, confirming
};

/** Slice words [a, b) and wrap selected ones in **bold** markup. Stripping ** gives an exact substring. */
function sliceWithBold(text: string, [a, b]: readonly [number, number], bold: number[] = []) {
  return splitWords(text)
    .slice(a, b)
    .map((w, i) => (bold.includes(a + i) ? `**${w}**` : w))
    .join(" ");
}

export function sampleProps(): RecitationProps {
  const arabic = loadSurahText(SAMPLE.surah, ARABIC_EDITION);
  const english = loadSurahText(SAMPLE.surah, SAMPLE.translation);
  const chapter = loadChapters().find((c) => c.number === SAMPLE.surah)!;
  const segments: Segment[] = [{
    surah: SAMPLE.surah,
    ayah: SAMPLE.ayah,
    arabic: sliceWithBold(getAyah(arabic, SAMPLE.ayah), SAMPLE.arabicWords),
    english: sliceWithBold(getAyah(english, SAMPLE.ayah), SAMPLE.englishWords, SAMPLE.boldEnglish),
    start: 0,
    end: 10,
  }];
  const problems = checkSegments(segments, arabic, english, { requireComplete: false });
  if (problems.length) throw new Error(`Text integrity check failed:\n${problems.join("\n")}`);
  return {
    format: "16:9",
    theme: "default",
    fps: 30,
    durationSec: 10,
    surah: { number: chapter.number, nameArabic: chapter.nameArabic, transliteration: chapter.transliteration },
    segments,
    footage: [],
    skipIntro: true,
    arabicFont: "amiri",
  };
}

async function main() {
  const frameArg = process.argv.indexOf("--frame");
  const frame = frameArg > 0 ? Number(process.argv[frameArg + 1]) : 15;
  const themeArg = process.argv.indexOf("--theme");
  const theme = themeArg > 0 ? process.argv[themeArg + 1] : "default";
  const base = { ...sampleProps(), theme };
  await mkdir("work", { recursive: true });
  await mkdir("output", { recursive: true });
  await writeFile("work/props.json", JSON.stringify({ ...base, format: "16:9" }, null, 1));

  const serveUrl = await bundle({ entryPoint: path.resolve("src/index.ts") });
  const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? null;

  for (const [id, suffix] of [
    ["Recitation-16x9", "16x9"],
    ["Recitation-9x16", "9x16"],
  ] as const) {
    const inputProps = { ...base, format: suffix === "16x9" ? "16:9" : "9:16" };
    const composition = await selectComposition({ serveUrl, id, inputProps, browserExecutable });
    const output = `output/still-${SAMPLE.surah}-${SAMPLE.ayah}-${suffix}${theme === "default" ? "" : `-${theme}`}.png`;
    await renderStill({ composition, serveUrl, output, inputProps, frame, browserExecutable });
    console.log(`wrote ${output}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
