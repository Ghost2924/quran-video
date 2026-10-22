// Passage detection: which surahs and ayahs does the recording contain?
//
//   npm run detect -- [input/job.json]
//
// Transcribes the audio (pipeline/detect.py), matches the transcript against the whole Quran
// (pipeline/lib/match.ts) and writes work/passages.json, which every later stage reads.
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pythonBin } from "./align.ts";
import { ensureAllArabic } from "./fetch-text.ts";
import { loadJob, progress, workFile, type JobContext } from "./lib/job.ts";
import { buildCorpus, detectPassages, type Detection } from "./lib/match.ts";
import { run } from "./lib/proc.ts";
import { ARABIC_EDITION, describePassages, loadSurahText } from "./lib/quran.ts";

const MIN_COVERAGE = 0.4;

export async function detect(ctx: JobContext): Promise<Detection> {
  await mkdir(ctx.workDir, { recursive: true });
  const transcriptFile = workFile(ctx, "transcript.json");
  // Reuse a transcript of this same recording by the same model (re-running detection after a fix is instant).
  const model = process.env.DETECT_MODEL ?? "tarteel-ai/whisper-base-ar-quran";
  const reusable =
    existsSync(transcriptFile) &&
    statSync(transcriptFile).mtimeMs > statSync(ctx.audioFile).mtimeMs &&
    JSON.parse(readFileSync(transcriptFile, "utf8")).model === model;
  if (reusable) progress("detect", "reusing the earlier transcript of this recording");
  else try {
    await run(pythonBin(), [path.resolve("pipeline/detect.py"), ctx.audioFile, transcriptFile]);
  } catch (err: any) {
    const out: string = err.message ?? "";
    if (/No module named|ModuleNotFoundError|Could not start/.test(out)) {
      throw new Error("Speech recognition isn't installed yet. In Terminal, in the project folder, run: npm run setup:python");
    }
    const line = out.split("\n").reverse().find((l) => /^\w*(Error|Exception)\b.*:/.test(l.trim()));
    throw new Error(`Passage detection failed: ${line?.trim() ?? out.split("\n").filter(Boolean).pop()}`);
  }
  const transcript = JSON.parse(await readFile(transcriptFile, "utf8"));

  progress("detect", "matching against the Quran text");
  await ensureAllArabic();
  const ayahs = [];
  for (let s = 1; s <= 114; s++) for (const a of loadSurahText(s, ARABIC_EDITION).ayahs) ayahs.push({ surah: s, ayah: a.ayah, text: a.text });
  const result = detectPassages(transcript.text, buildCorpus(ayahs));

  if (!result.passages.length || result.coverage < MIN_COVERAGE) {
    throw new Error(
      "Couldn't recognise which surahs this recording contains. Untick “Detect automatically” and choose the surah and ayahs yourself.",
    );
  }
  await writeFile(workFile(ctx, "passages.json"), JSON.stringify({ ...result, transcriptModel: transcript.model }, null, 1));
  progress(
    "detect",
    `done: ${result.istiadha ? "isti'adha, " : ""}${describePassages(result.passages)}${result.coverage < 0.7 ? " (low confidence — check it)" : ""}`,
  );
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  detect(loadJob()).catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
