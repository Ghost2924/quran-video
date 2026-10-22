// Audio prep: loudness-normalize the recitation to -14 LUFS (two-pass ffmpeg loudnorm),
// 0.5s fade-in, 1.5s fade-out. Writes work/audio.wav + work/audio.json.
//
//   npm run audio -- [input/job.json]
import { mkdir, writeFile } from "node:fs/promises";
import { loadJob, progress, workFile, type JobContext } from "./lib/job.ts";
import { probeDuration, run } from "./lib/proc.ts";

const TARGET = { I: -14, TP: -1.5, LRA: 11 };
const FADE_IN = 0.5;
const FADE_OUT = 1.5;

export interface AudioInfo {
  file: string;
  duration: number;
  input: { lufs: number; truePeak: number };
  output: { lufs: number; truePeak: number };
}

const lastJson = (text: string) => JSON.parse(text.slice(text.lastIndexOf("{"), text.lastIndexOf("}") + 1));

async function measure(file: string, filterPrefix = "") {
  const out = await run(
    "ffmpeg",
    ["-hide_banner", "-nostdin", "-i", file, "-af", `${filterPrefix}loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}:print_format=json`, "-f", "null", "-"],
    { quiet: true },
  );
  return lastJson(out);
}

export async function prepareAudio(ctx: JobContext): Promise<AudioInfo> {
  await mkdir(ctx.workDir, { recursive: true });
  const out = workFile(ctx, "audio.wav");
  const duration = await probeDuration(ctx.audioFile);

  progress("audio", "measuring loudness");
  const m = await measure(ctx.audioFile);
  const loudnorm =
    `loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}` +
    `:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}` +
    `:offset=${m.target_offset}:linear=true`;
  const fades = `afade=t=in:d=${FADE_IN},afade=t=out:st=${Math.max(0, duration - FADE_OUT).toFixed(3)}:d=${FADE_OUT}`;

  progress("audio", "normalizing to -14 LUFS");
  await run("ffmpeg", ["-hide_banner", "-nostdin", "-y", "-i", ctx.audioFile, "-af", `${loudnorm},${fades}`, "-ar", "48000", "-c:a", "pcm_s16le", out], {
    quiet: true,
  });

  const check = await measure(out);
  const info: AudioInfo = {
    file: out,
    duration: await probeDuration(out),
    input: { lufs: Number(m.input_i), truePeak: Number(m.input_tp) },
    output: { lufs: Number(check.input_i), truePeak: Number(check.input_tp) },
  };
  await writeFile(workFile(ctx, "audio.json"), JSON.stringify(info, null, 1));
  progress("audio", `done: ${info.duration.toFixed(1)}s, ${info.input.lufs} → ${info.output.lufs} LUFS, peak ${info.output.truePeak} dBTP`);
  return info;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  prepareAudio(loadJob()).catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
