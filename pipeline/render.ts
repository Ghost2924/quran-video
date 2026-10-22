// Stage 5 — final render: MP4 per format (H.264 CRF 16, BT.709, 30fps, AAC 256k) + thumbnails.
//
//   npm run render -- [input/job.json] [--prores]
import { readFile } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { FootagePlan } from "./footage.ts";
import { loadJob, progress, workFile, type JobContext } from "./lib/job.ts";
import { buildProps, stageAssets } from "./lib/props.ts";
import { formatSuffix, makeBundle, renderFrame, renderVideo } from "./lib/remotion.ts";

export async function render(ctx: JobContext, opts: { prores?: boolean } = {}) {
  const plan: FootagePlan = JSON.parse(await readFile(workFile(ctx, "footage.json"), "utf8").catch(() => '{"warnings":[]}'));
  await stageAssets(ctx, plan);
  await mkdir(ctx.outputDir, { recursive: true });
  const serveUrl = await makeBundle();
  const outputs: string[] = [];

  for (const format of ctx.job.formats) {
    const props = await buildProps(ctx, format, { withFootage: true });
    const base = path.join(ctx.outputDir, `${ctx.baseName}-${formatSuffix(format)}`);

    progress("render", `rendering ${format}`);
    await renderVideo(serveUrl, props, `${base}.mp4`);
    outputs.push(`${base}.mp4`);
    if (opts.prores || ctx.job.prores) {
      await renderVideo(serveUrl, props, `${base}.mov`, { stage: "render", codec: "prores" });
      outputs.push(`${base}.mov`);
    }

    // Thumbnail: first phrase, surah name large and centred.
    const thumb = path.join(ctx.outputDir, `${ctx.baseName}-thumbnail${format === "16:9" ? "" : "-9x16"}.png`);
    const first = props.segments[0];
    await renderFrame(serveUrl, { ...props, skipIntro: true, thumbnail: true }, thumb, Math.round(((first?.start ?? 0) + 0.6) * props.fps));
    outputs.push(thumb);
  }
  progress("render", `done: ${outputs.map((o) => path.basename(o)).join(", ")}`);
  return outputs;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  render(loadJob(), { prores: process.argv.includes("--prores") }).catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
