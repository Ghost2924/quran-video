// Job config + the directories every stage reads/writes.
//
// Every stage CLI takes an optional job.json path (default input/job.json). Inputs live next to
// job.json; intermediate files go to WORK_DIR (default work/), videos to OUTPUT_DIR (default output/).
// The local app runs each job in its own folder by setting those two variables.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { AspectRatio } from "../../src/theme.ts";
import type { ArabicText } from "./quran.ts";

try {
  process.loadEnvFile(".env");
} catch {
  // no .env — fine
}

/** One contiguous run of ayahs from one surah. A video can contain several, in recitation order. */
export interface Passage {
  surah: number;
  ayahStart: number;
  ayahEnd: number;
  /** The basmala is recited before this passage (aligned, not displayed). */
  basmala: boolean;
}

export interface Job {
  /** Detect the recited surahs/ayahs from the audio (writes work/passages.json). */
  detect?: boolean;
  /** Several passages in recitation order (overrides surah/ayahStart/ayahEnd). */
  passages?: Passage[];
  surah?: number;
  ayahStart?: number;
  ayahEnd?: number;
  audioStartsAtAyah?: number;
  "includesIsti'adha": boolean;
  includesBasmala: boolean;
  translation: string;
  /** Arabic shown on screen: "qpc-hafs" (default, KFGQPC Hafs font) or "tanzil" (Amiri Quran font). */
  arabicText?: ArabicText;
  formats: AspectRatio[];
  footageKeywords: string[];
  theme: string;
  /** false = no logo in the video, even if one was uploaded or saved as default. */
  logo?: boolean;
  /** Optional: footage-library file names to use, in this order (default: every library clip, shuffled). */
  footageClips?: string[];
  /** Optional: small handle shown on the video, e.g. "@__mohammedamin__". */
  watermark?: string;
  /** Optional: also export ProRes .mov files. */
  prores?: boolean;
  /** Optional: audio file name inside the input folder (default: first audio file found). */
  audio?: string;
}

export interface JobContext {
  job: Job;
  jobFile: string;
  inputDir: string;
  workDir: string;
  outputDir: string;
  /** Passages in recitation order (empty until detection has run for detect jobs). */
  passages: Passage[];
  /** The recording starts with the isti'adha. */
  istiadha: boolean;
  /** e.g. "2-89-92" — prefix for output files. */
  baseName: string;
  audioFile: string;
  logoFile?: string;
  /** input/background.(jpg|png|webp): one still picture used instead of footage clips. */
  backgroundFile?: string;
}

const AUDIO_EXT = [".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus"];

export function loadJob(argv = process.argv.slice(2)): JobContext {
  const jobFile = path.resolve(argv.find((a) => a.endsWith(".json")) ?? "input/job.json");
  if (!existsSync(jobFile)) throw new Error(`Job file not found: ${jobFile}`);
  const job: Job = JSON.parse(readFileSync(jobFile, "utf8"));
  validateJob(job);

  const inputDir = path.dirname(jobFile);
  const files = readdirSync(inputDir);
  const audioName = job.audio ?? files.find((f) => AUDIO_EXT.includes(path.extname(f).toLowerCase()));
  if (!audioName) throw new Error(`No recitation audio (${AUDIO_EXT.join(", ")}) found in ${inputDir}`);
  const logo = files.find((f) => /^logo\.(png|webp|svg)$/i.test(f));
  const background = files.find((f) => /^background\.(jpe?g|png|webp)$/i.test(f));
  const workDir = path.resolve(process.env.WORK_DIR ?? "work");

  let passages: Passage[];
  let istiadha = job["includesIsti'adha"] ?? false;
  if (job.passages?.length) passages = job.passages;
  else if (job.detect) {
    const detected = path.join(workDir, "passages.json");
    const d = existsSync(detected) ? JSON.parse(readFileSync(detected, "utf8")) : { passages: [], istiadha };
    passages = d.passages;
    istiadha = d.istiadha;
  } else passages = [{ surah: job.surah!, ayahStart: job.ayahStart!, ayahEnd: job.ayahEnd!, basmala: job.includesBasmala ?? false }];

  return {
    job,
    jobFile,
    inputDir,
    workDir,
    outputDir: path.resolve(process.env.OUTPUT_DIR ?? "output"),
    passages,
    istiadha,
    baseName: baseNameOf(passages),
    audioFile: path.join(inputDir, audioName),
    logoFile: logo && job.logo !== false ? path.join(inputDir, logo) : undefined,
    backgroundFile: background ? path.join(inputDir, background) : undefined,
  };
}

export function baseNameOf(passages: Passage[]): string {
  if (!passages.length) return "recitation";
  const [a, b] = [passages[0], passages[passages.length - 1]];
  return passages.length === 1 ? `${a.surah}-${a.ayahStart}-${a.ayahEnd}` : `${a.surah}-${a.ayahStart}_to_${b.surah}-${b.ayahEnd}`;
}

const validPassage = (p: Partial<Passage>) =>
  Number.isInteger(p.surah) && p.surah! >= 1 && p.surah! <= 114 && p.ayahStart! >= 1 && p.ayahEnd! >= p.ayahStart!;

export function validateJob(job: Job) {
  const problems: string[] = [];
  if (job.passages?.length) {
    if (!job.passages.every(validPassage)) problems.push("every passage needs surah 1-114 and ayahStart <= ayahEnd");
  } else if (!job.detect) {
    if (!validPassage({ surah: job.surah, ayahStart: job.ayahStart, ayahEnd: job.ayahEnd })) problems.push("surah must be 1-114 and ayahStart <= ayahEnd (or set detect: true)");
    if (job.audioStartsAtAyah !== undefined && job.audioStartsAtAyah !== job.ayahStart) {
      problems.push("audioStartsAtAyah must equal ayahStart (trim the audio to the passage)");
    }
  }
  if (!job.formats?.length || job.formats.some((f) => f !== "16:9" && f !== "9:16")) problems.push('formats must be "16:9" and/or "9:16"');
  job.translation ??= "en.sahih";
  job.theme ??= "default";
  job.footageKeywords ??= [];
  if (problems.length) throw new Error(`Invalid job.json: ${problems.join("; ")}`);
}

export const workFile = (ctx: JobContext, name: string) => path.join(ctx.workDir, name);

/** Print a machine-readable progress line (the local app parses these). */
export const progress = (stage: string, message: string) => console.log(`::${stage}:: ${message}`);
