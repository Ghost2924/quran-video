// Stage 4 — stock footage. Order of preference:
//   1. clips in the job's input/footage/ folder (this video only)
//   2. clips in footage-library/ (your own library, shared by every job)
//   3. Pexels, then Pixabay search (needs a free API key in .env)
//
//   npm run footage -- [input/job.json]
//
// Writes work/footage.json: per format, the clip schedule on the output timeline plus attribution.
// Downloads are cached in cache/footage/ and reused across jobs.
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getTheme, type AspectRatio } from "../src/theme.ts";
import type { Segment } from "../src/remotion/types.ts";
import type { AudioInfo } from "./audio.ts";
import { loadJob, progress, workFile, type JobContext } from "./lib/job.ts";
import { probeDuration, run } from "./lib/proc.ts";
import { leadInSec, totalSec } from "./lib/timeline.ts";

const CACHE = path.resolve("cache/footage");
export const LIBRARY = path.resolve("footage-library");
const MIN_CLIP_SEC = 10;
const SLOT = { minSec: 15, maxSec: 25, maxAyahs: 3, minLastSec: 6 };
const MIN_PLAYBACK_RATE = 0.5;

const EXCLUDE = new Set(
  ("people person persons man men woman women girl boy child children kid kids baby face faces portrait human hand hands " +
    "crowd couple family selfie model tourist hiker surfer swimmer " +
    "animal animals bird birds dog dogs cat cats horse horses cow cows sheep fish deer insect bee butterfly wildlife pet " +
    "text letters word words sign logo city cities urban street streets building buildings skyline traffic road car cars " +
    "vehicle bus train boat ship drone-shot-of-city church temple statue flag").split(" "),
);

export interface Candidate {
  source: "pexels" | "pixabay" | "local";
  id: string;
  duration: number;
  width: number;
  height: number;
  downloadUrl: string;
  pageUrl: string;
  author?: string;
  authorUrl?: string;
  keyword: string;
}

export interface ScheduledClip {
  src: string; // path relative to public/ at render time (public/job/footage/...)
  file: string; // absolute cached file
  start: number;
  end: number;
  playbackRate: number;
  source: Candidate["source"];
  id: string;
  pageUrl: string;
  author?: string;
  authorUrl?: string;
}

export type FootagePlan = Partial<Record<AspectRatio, ScheduledClip[]>> & { warnings: string[] };

const SIZE: Record<AspectRatio, { w: number; h: number; orientation: "landscape" | "portrait" }> = {
  "16:9": { w: 1920, h: 1080, orientation: "landscape" },
  "9:16": { w: 1080, h: 1920, orientation: "portrait" },
};

const words = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter(Boolean);
export const isExcluded = (text: string) => words(text).some((w) => EXCLUDE.has(w));

// ------------------------------------------------------------------ search

async function searchPexels(keyword: string, orientation: string, key: string): Promise<Candidate[]> {
  const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(keyword)}&orientation=${orientation}&size=large&per_page=40`;
  const res = await fetch(url, { headers: { Authorization: key } });
  if (!res.ok) throw new Error(`Pexels HTTP ${res.status}`);
  const body: any = await res.json();
  return (body.videos ?? []).flatMap((v: any): Candidate[] => {
    // The page URL slug is Pexels' description of the clip, e.g. /video/waterfall-in-a-forest-123/
    const description = `${v.url ?? ""} ${(v.tags ?? []).join(" ")}`.replace(/https?:\/\/www\.pexels\.com\/video\//, "");
    if (isExcluded(description)) return [];
    const minSide = Math.min(1920, 1080);
    const files = (v.video_files ?? [])
      .filter((f: any) => f.file_type === "video/mp4" && f.width && f.height && Math.min(f.width, f.height) >= minSide && Math.max(f.width, f.height) <= 3840)
      .sort((a: any, b: any) => b.width * b.height - a.width * a.height); // 4K preferred
    if (!files.length) return [];
    return [
      {
        source: "pexels",
        id: String(v.id),
        duration: v.duration,
        width: files[0].width,
        height: files[0].height,
        downloadUrl: files[0].link,
        pageUrl: v.url,
        author: v.user?.name,
        authorUrl: v.user?.url,
        keyword,
      },
    ];
  });
}

async function searchPixabay(keyword: string, orientation: string, key: string): Promise<Candidate[]> {
  const url = `https://pixabay.com/api/videos/?key=${key}&q=${encodeURIComponent(keyword)}&video_type=film&safesearch=true&per_page=50`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Pixabay HTTP ${res.status}`);
  const body: any = await res.json();
  return (body.hits ?? []).flatMap((h: any): Candidate[] => {
    if (isExcluded(h.tags ?? "")) return [];
    const v = h.videos?.large?.width ? h.videos.large : h.videos?.medium;
    if (!v?.url || Math.min(v.width, v.height) < 1080) return [];
    const isPortrait = v.height > v.width;
    if ((orientation === "portrait") !== isPortrait) return [];
    return [
      {
        source: "pixabay",
        id: String(h.id),
        duration: h.duration,
        width: v.width,
        height: v.height,
        downloadUrl: v.url,
        pageUrl: h.pageURL,
        author: h.user,
        authorUrl: h.user_id ? `https://pixabay.com/users/${h.user}-${h.user_id}/` : undefined,
        keyword,
      },
    ];
  });
}

async function localCandidates(dir: string): Promise<Candidate[]> {
  if (!existsSync(dir)) return [];
  const files = (await readdir(dir)).filter((f) => /\.(mp4|mov|m4v|webm)$/i.test(f)).sort();
  return Promise.all(
    files.map(async (f) => {
      const file = path.join(dir, f);
      return { source: "local" as const, id: f, duration: await probeDuration(file), width: 0, height: 0, downloadUrl: file, pageUrl: file, keyword: "" };
    }),
  );
}

/** Deterministic shuffle (seeded by the job name) so different videos open with different clips. */
function shuffle<T>(items: T[], seed: string): T[] {
  let h = [...seed].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    h = (h * 1103515245 + 12345) >>> 0;
    const j = h % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Interleave results across keywords so consecutive clips vary. */
function interleave(lists: Candidate[][]): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const c = l[i];
      if (c && c.duration >= MIN_CLIP_SEC && !seen.has(`${c.source}-${c.id}`)) {
        seen.add(`${c.source}-${c.id}`);
        out.push(c);
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ schedule

/** Clip-change points on the output timeline: every 1–3 ayahs or ~15–25s. */
export function planSlots(segments: Segment[], leadIn: number, total: number): Array<{ start: number; end: number }> {
  const ayahStarts: number[] = [];
  const surahStarts = new Set<number>();
  segments.forEach((s, i) => {
    const prev = segments[i - 1];
    if (prev && (s.ayah !== prev.ayah || s.surah !== prev.surah || s.passage !== prev.passage)) ayahStarts.push(s.start + leadIn);
    // A new passage (surah or rak'ah) gets a new clip.
    if (prev && s.passage !== prev.passage) surahStarts.add(s.start + leadIn);
  });
  const segStarts = segments.map((s) => s.start + leadIn);

  const cuts: number[] = [];
  let slotStart = 0;
  let ayahs = 1;
  const boundaries = [...ayahStarts, total];
  for (const b of boundaries) {
    // Force a cut inside a long stretch at the phrase boundary nearest slotStart + 20s.
    while (b - slotStart > SLOT.maxSec) {
      const target = slotStart + (SLOT.minSec + SLOT.maxSec) / 2;
      const inside = segStarts.filter((t) => t > slotStart + SLOT.minSec && t < Math.min(b, slotStart + SLOT.maxSec));
      const cut = inside.length ? inside.reduce((a, t) => (Math.abs(t - target) < Math.abs(a - target) ? t : a)) : slotStart + SLOT.maxSec;
      if (b - cut < SLOT.minLastSec) break;
      cuts.push(cut);
      slotStart = cut;
      ayahs = 1;
    }
    if (b >= total) break;
    if (ayahs >= SLOT.maxAyahs || b - slotStart >= SLOT.minSec || (surahStarts.has(b) && b - slotStart >= SLOT.minLastSec)) {
      cuts.push(b);
      slotStart = b;
      ayahs = 1;
    } else ayahs++;
  }
  if (cuts.length && total - cuts[cuts.length - 1] < SLOT.minLastSec) cuts.pop();
  const edges = [0, ...cuts, total];
  return edges.slice(0, -1).map((start, i) => ({ start, end: edges[i + 1] }));
}

/** Give each slot a clip long enough to cover it (slowing playback to at most 0.5x).
 *  Clips are never repeated unless `allowReuse` (fewer own clips than slots); then the least-used goes next. */
export function assign(slots: Array<{ start: number; end: number }>, candidates: Candidate[], fade: number, allowReuse: boolean) {
  const uses = candidates.map(() => 0);
  const out: Array<{ start: number; end: number; clip: Candidate; playbackRate: number }> = [];
  const pick = (ok: (c: Candidate) => boolean) => {
    let best = -1;
    candidates.forEach((c, i) => {
      if (!ok(c) || (!allowReuse && uses[i] > 0)) return;
      if (best < 0 || uses[i] < uses[best]) best = i;
    });
    return best;
  };
  const queue = [...slots];
  while (queue.length) {
    const slot = queue.shift()!;
    const need = slot.end - slot.start + fade;
    let idx = pick((c) => c.duration >= need * MIN_PLAYBACK_RATE);
    if (idx < 0 && slot.end - slot.start > 2 * MIN_CLIP_SEC) {
      const mid = (slot.start + slot.end) / 2;
      queue.unshift({ start: slot.start, end: mid }, { start: mid, end: slot.end });
      continue;
    }
    if (idx < 0) idx = pick(() => true);
    if (idx < 0) throw new Error("Not enough footage clips for this video. Add clips to the footage library or more search words.");
    uses[idx]++;
    const clip = candidates[idx];
    out.push({ ...slot, clip, playbackRate: Math.max(MIN_PLAYBACK_RATE, Math.min(1, (clip.duration - 0.1) / need)) });
  }
  return out;
}

// ------------------------------------------------------------------ download + prep

async function download(c: Candidate): Promise<string> {
  if (c.source === "local") return c.downloadUrl;
  const raw = path.join(CACHE, "raw", `${c.source}-${c.id}.mp4`);
  if (existsSync(raw)) return raw;
  await mkdir(path.dirname(raw), { recursive: true });
  const res = await fetch(c.downloadUrl);
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${c.pageUrl}`);
  const tmp = `${raw}.part`;
  await writeFile(tmp, Buffer.from(await res.arrayBuffer()));
  await rename(tmp, raw);
  return raw;
}

/** Re-encode to exactly the frame size (cover + centre crop), 30fps, no audio, fast-seeking H.264. */
async function prepare(c: Candidate, rawFile: string, format: AspectRatio): Promise<string> {
  const { w, h } = SIZE[format];
  const name = c.source === "local" ? `local-${path.parse(c.id).name}-${w}x${h}.mp4` : `${c.source}-${c.id}-${w}x${h}.mp4`;
  const out = path.join(CACHE, name);
  if (existsSync(out)) return out;
  const tmp = out.replace(/\.mp4$/, ".part.mp4");
  await run(
    "ffmpeg",
    ["-hide_banner", "-nostdin", "-y", "-i", rawFile, "-an", "-vf", `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=30`,
      "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-g", "30", "-movflags", "+faststart", tmp],
    { quiet: true },
  );
  await rename(tmp, out);
  return out;
}

// ------------------------------------------------------------------ main

export async function fetchFootage(ctx: JobContext): Promise<FootagePlan> {
  const { job } = ctx;
  const theme = getTheme(job.theme);
  const segments: Segment[] = JSON.parse(await readFile(workFile(ctx, "segments.json"), "utf8"));
  const audio: AudioInfo = JSON.parse(await readFile(workFile(ctx, "audio.json"), "utf8"));
  const fade = theme.motion.footageCrossfadeMs / 1000;
  const plan: FootagePlan = { warnings: [] };
  if (ctx.backgroundFile) {
    // One still picture for the whole video: nothing to search or download.
    progress("footage", `using background picture ${path.basename(ctx.backgroundFile)}`);
    for (const format of job.formats) plan[format] = [];
    await writeFile(workFile(ctx, "footage.json"), JSON.stringify(plan, null, 1));
    return plan;
  }
  await mkdir(CACHE, { recursive: true });

  let local = await localCandidates(path.join(ctx.inputDir, "footage"));
  if (!local.length && job.footageClips?.length) {
    // Clips picked in the app: only these, in the order picked.
    const library = await localCandidates(LIBRARY);
    const missing = job.footageClips.filter((f) => !library.some((c) => c.id === f));
    if (missing.length) plan.warnings.push(`Picked clips no longer in the footage library: ${missing.join(", ")}`);
    local = job.footageClips.map((f) => library.find((c) => c.id === f)).filter((c): c is Candidate => Boolean(c));
  }
  if (!local.length) local = shuffle(await localCandidates(LIBRARY), ctx.baseName);
  const pexelsKey = process.env.PEXELS_API_KEY;
  const pixabayKey = process.env.PIXABAY_API_KEY;

  for (const format of job.formats) {
    const slots = planSlots(segments, leadInSec(theme, format), totalSec(theme, audio.duration, format));
    let candidates: Candidate[] = local;
    if (!local.length) {
      if (!pexelsKey && !pixabayKey) {
        plan.warnings.push("No clips in footage-library/ and no PEXELS_API_KEY / PIXABAY_API_KEY — using a plain background.");
        plan[format] = [];
        continue;
      }
      const lists: Candidate[][] = [];
      for (const orientation of [SIZE[format].orientation, "landscape"] as const) {
        for (const kw of job.footageKeywords) {
          progress("footage", `searching "${kw}" (${orientation})`);
          const found: Candidate[] = [];
          if (pexelsKey) found.push(...(await searchPexels(kw, orientation, pexelsKey).catch((e) => (plan.warnings.push(`Pexels "${kw}": ${e.message}`), []))));
          if (pixabayKey) found.push(...(await searchPixabay(kw, orientation, pixabayKey).catch((e) => (plan.warnings.push(`Pixabay "${kw}": ${e.message}`), []))));
          lists.push(found);
        }
        if (interleave(lists).length >= slots.length + 2) break; // enough without falling back to cropped landscape
      }
      candidates = interleave(lists);
    }

    // Own clips may repeat only when there are fewer clips than slots.
    const scheduled = assign(slots, candidates, fade, local.length > 0 && local.length < slots.length);
    const clips: ScheduledClip[] = [];
    for (const [i, s] of scheduled.entries()) {
      progress("footage", `${format}: clip ${i + 1}/${scheduled.length} (${s.clip.source} ${s.clip.id})`);
      const file = await prepare(s.clip, await download(s.clip), format);
      clips.push({
        src: `job/footage/${path.basename(file)}`,
        file,
        start: s.start,
        end: s.end,
        playbackRate: s.playbackRate,
        source: s.clip.source,
        id: s.clip.id,
        pageUrl: s.clip.pageUrl,
        author: s.clip.author,
        authorUrl: s.clip.authorUrl,
      });
    }
    plan[format] = clips;
  }

  await writeFile(workFile(ctx, "footage.json"), JSON.stringify(plan, null, 1));
  for (const w of plan.warnings) progress("footage", `warning: ${w}`);
  progress("footage", `done: ${job.formats.map((f) => `${f} ${plan[f]?.length ?? 0} clips`).join(", ")}`);
  return plan;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  fetchFootage(loadJob()).catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
