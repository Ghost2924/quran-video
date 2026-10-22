// Builds Remotion props for a job from work/ files, and stages render assets in public/job/.
import { existsSync } from "node:fs";
import { copyFile, link, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { getTheme, type AspectRatio } from "../../src/theme.ts";
import type { RecitationProps, Segment } from "../../src/remotion/types.ts";
import type { AlignedWord } from "../align.ts";
import { refineSegments } from "../segment.ts";
import type { AudioInfo } from "../audio.ts";
import type { FootagePlan } from "../footage.ts";
import { checkAllSegments } from "./integrity.ts";
import { workFile, type JobContext } from "./job.ts";
import { displayEdition, loadChapters, splitWords } from "./quran.ts";
import { leadInSec, totalSec } from "./timeline.ts";

export const PUBLIC_JOB = path.resolve("public/job");
const readJson = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, "utf8"));

/** Copy (hard-link when possible) this job's audio, logo and footage into public/job/. */
export async function stageAssets(ctx: JobContext, plan?: FootagePlan) {
  await rm(PUBLIC_JOB, { recursive: true, force: true });
  await mkdir(path.join(PUBLIC_JOB, "footage"), { recursive: true });
  const put = async (from: string, to: string) => {
    const dest = path.join(PUBLIC_JOB, to);
    if (existsSync(dest)) return;
    await link(from, dest).catch(() => copyFile(from, dest));
  };
  await put(workFile(ctx, "audio.wav"), "audio.wav");
  if (ctx.logoFile) await put(ctx.logoFile, `logo${path.extname(ctx.logoFile)}`);
  if (ctx.backgroundFile) await put(ctx.backgroundFile, `background${path.extname(ctx.backgroundFile).toLowerCase()}`);
  for (const format of ["16:9", "9:16"] as const) {
    for (const clip of plan?.[format] ?? []) await put(clip.file, clip.src.replace(/^job\//, ""));
  }
}

export async function buildProps(
  ctx: JobContext,
  format: AspectRatio,
  opts: { withFootage: boolean; highlightWords?: boolean } = { withFootage: true },
): Promise<RecitationProps> {
  const { job } = ctx;
  const theme = getTheme(job.theme);
  const audio = await readJson<AudioInfo>(workFile(ctx, "audio.json"));
  const edited = await readJson<Segment[]>(workFile(ctx, "segments.json"));
  const words = await readJson<AlignedWord[]>(workFile(ctx, "alignment.json"));
  const plan = opts.withFootage && existsSync(workFile(ctx, "footage.json")) ? await readJson<FootagePlan>(workFile(ctx, "footage.json")) : undefined;

  // segments.json may have been hand-edited: re-check before every render.
  const problems = checkAllSegments(edited, job.translation, { requireComplete: true }, displayEdition(job));
  if (problems.length) throw new Error(`Text integrity check failed — fix work/segments.json:\n${problems.join("\n")}`);

  // Vertical formats show less text per screen: split long phrases again.
  const limits = theme.layouts[format].phrase;
  const segments = limits ? refineSegments(edited, words, limits) : edited;
  if (limits) {
    const refined = checkAllSegments(segments, job.translation, { requireComplete: true }, displayEdition(job));
    if (refined.length) throw new Error(`Text integrity check failed after splitting phrases for ${format}:\n${refined.join("\n")}`);
  }

  const leadIn = leadInSec(theme, format);
  // Attach word timings (for the sync preview) by walking each ayah's words in order.
  const cursor = new Map<string, number>();
  const shifted = segments.map((s) => {
    const n = splitWords(s.arabic).length;
    const key = `${s.passage ?? 0}:${s.surah}:${s.ayah}`;
    const from = cursor.get(key) ?? 0;
    cursor.set(key, from + n);
    const ws = words.filter((w) => (w.passage ?? 0) === (s.passage ?? 0) && w.surah === s.surah && w.ayah === s.ayah && !w.hidden).slice(from, from + n);
    return {
      ...s,
      start: s.start + leadIn,
      end: s.end + leadIn,
      words: ws.length === n ? ws.map((w) => ({ start: w.start + leadIn, end: w.end + leadIn })) : undefined,
    };
  });

  // Short intro: the first phrase is on screen from the first frame (no wait for the reciter).
  if (theme.layouts[format].intro && shifted.length) shifted[0] = { ...shifted[0], start: 0 };

  const chapters = loadChapters();
  const surahs = Object.fromEntries(
    [...new Set(segments.map((s) => s.surah))].map((n) => {
      const c = chapters.find((ch) => ch.number === n)!;
      return [n, { nameArabic: c.nameArabic, transliteration: c.transliteration }];
    }),
  );
  const first = segments[0]?.surah ?? ctx.passages[0].surah;
  return {
    format,
    theme: job.theme,
    fps: 30,
    durationSec: totalSec(theme, audio.duration, format),
    surah: { number: first, ...surahs[first] },
    surahs,
    segments: shifted,
    backgroundImage: ctx.backgroundFile && opts.withFootage ? `job/background${path.extname(ctx.backgroundFile).toLowerCase()}` : undefined,
    footage: ctx.backgroundFile ? [] : (plan?.[format] ?? []).map(({ src, start, end, playbackRate }) => ({ src, start, end, playbackRate })),
    audio: "job/audio.wav",
    audioStartSec: leadIn,
    logo: ctx.logoFile ? `job/logo${path.extname(ctx.logoFile)}` : undefined,
    highlightWords: opts.highlightWords,
    watermark: job.watermark?.trim() || undefined,
    arabicFont: job.arabicText === "tanzil" ? "amiri" : "hafs",
  };
}
