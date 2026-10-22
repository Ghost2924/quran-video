// Stage 2 — prepares the aligner input from the verified text cache and runs pipeline/align.py.
//
//   npm run align -- [input/job.json]
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadJob, progress, workFile, type JobContext } from "./lib/job.ts";
import { run } from "./lib/proc.ts";
import { describePassages, displayEdition, getAyah, loadSurahText, splitWords } from "./lib/quran.ts";

export interface AlignedWord {
  /** Index into the job's passages. */
  passage?: number;
  surah: number;
  /** 0 for a basmala recited before a passage (aligned but not displayed). */
  ayah: number;
  wordIndex: number;
  text: string;
  start: number;
  end: number;
  score: number;
  /** True for tokens with nothing to pronounce (waqf marks etc.). */
  mark?: boolean;
  /** Aligned but not displayed (a basmala before a passage). */
  hidden?: boolean;
  /** The reciter said this word (and a few after it) earlier, then stopped and repeated: start of that first take. */
  firstTake?: number;
}

export interface AlignmentMeta {
  prefix: Array<{ label: string; start: number; end: number }>;
  /** Speech regions found by voice-activity detection, [start, end] seconds (null if VAD unavailable). */
  speech?: Array<[number, number]> | null;
  warnings: Array<{ ayah: number; message: string; maxGap: number; longestWord: number; meanScore: number }>;
  duration: number;
}

export function pythonBin() {
  if (process.env.PYTHON) return process.env.PYTHON;
  const venv = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";
  return existsSync(venv) ? path.resolve(venv) : "python3";
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/**
 * Catch a passage that doesn't match the recording (e.g. ayahs 1-1 picked for a 5-minute file):
 * returns an error message when lots of recitation falls outside the aligned words, else null.
 */
export function coverageProblem(words: AlignedWord[], meta: AlignmentMeta, passage: string): string | null {
  const spoken = words.filter((w) => !w.mark);
  if (!spoken.length) return "No words could be aligned to the recording.";
  const from = Math.min(spoken[0].start, ...meta.prefix.map((p) => p.start));
  const to = spoken[spoken.length - 1].end;
  const outside = meta.speech
    ? meta.speech.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, from - 1) - a) + Math.max(0, b - Math.max(a, to + 1)), 0)
    : Math.max(0, meta.duration - (to - from) - 10);
  // Even slow mujawwad recitation averages well under 6s per word (pauses included).
  const tooSlow = (to - from) / spoken.length > 6 && to - from > 30;
  if (outside <= Math.max(15, 0.25 * (to - from)) && !tooSlow) return null;
  return (
    `The recording is ${mmss(meta.duration)} long, but ${passage} only matched ${mmss(to - from)} of it ` +
    (tooSlow ? `(${spoken.length} words spread over ${mmss(to - from)}). ` : `(about ${mmss(outside)} of recitation is outside the selected ayahs). `) +
    `Check the surah and From/To ayahs — the recording must start at the first ayah and end at the last ` +
    `(trim any talk, dua or extra ayahs first).`
  );
}

export async function align(ctx: JobContext) {
  if (!ctx.passages.length) throw new Error("No passages to align — pick the surah and ayahs, or run detection first.");
  const words: Array<{ passage: number; surah: number; ayah: number; wordIndex: number; text: string; hidden?: boolean }> = [];
  for (const [passage, p] of ctx.passages.entries()) {
    const arabic = loadSurahText(p.surah, displayEdition(ctx.job));
    if (p.basmala) {
      if (!arabic.bismillah) throw new Error(`Surah ${p.surah} has no basmala in the source text`);
      splitWords(arabic.bismillah).forEach((text, wordIndex) => words.push({ passage, surah: p.surah, ayah: 0, wordIndex, text, hidden: true }));
    }
    for (let ayah = p.ayahStart; ayah <= p.ayahEnd; ayah++) {
      splitWords(getAyah(arabic, ayah)).forEach((text, wordIndex) => words.push({ passage, surah: p.surah, ayah, wordIndex, text }));
    }
  }
  const prefix = ctx.istiadha ? [{ label: "istiadha", text: "" }] : []; // text supplied by align.py

  await mkdir(ctx.workDir, { recursive: true });
  const input = workFile(ctx, "align-input.json");
  await writeFile(input, JSON.stringify({ audio: ctx.audioFile, words, prefix }, null, 1));

  progress("align", `aligning ${words.length} words (${describePassages(ctx.passages)})`);
  try {
    await run(pythonBin(), [path.resolve("pipeline/align.py"), input, workFile(ctx, "alignment.json")]);
  } catch (err: any) {
    const out: string = err.message ?? "";
    if (/No module named|ModuleNotFoundError|Could not start/.test(out)) {
      throw new Error("Voice sync isn't installed yet. In Terminal, in the project folder, run: npm run setup:python");
    }
    // Surface the Python exception line (last "SomethingError: ..." line), not the whole traceback.
    const line = out.split("\n").reverse().find((l) => /^\w*(Error|Exception)\b.*:/.test(l.trim()));
    throw new Error(`Voice sync failed: ${line?.trim() ?? out.split("\n").filter(Boolean).pop()}`);
  }

  const aligned: AlignedWord[] = JSON.parse(await readFile(workFile(ctx, "alignment.json"), "utf8"));
  const meta: AlignmentMeta = JSON.parse(await readFile(workFile(ctx, "alignment.meta.json"), "utf8"));
  const problem = coverageProblem(aligned, meta, describePassages(ctx.passages));
  if (problem) throw new Error(problem);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  align(loadJob()).catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
