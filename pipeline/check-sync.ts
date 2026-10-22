// Fast sync preview: 16:9 at half resolution, plain background, each Arabic word turns gold while
// it is recited. Watch it before the full render to catch timing problems.
//
//   npm run check-sync -- [input/job.json]
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { loadJob, progress, type JobContext } from "./lib/job.ts";
import { buildProps, stageAssets } from "./lib/props.ts";
import { makeBundle, renderVideo } from "./lib/remotion.ts";

export async function checkSync(ctx: JobContext, serveUrl?: string) {
  await stageAssets(ctx);
  await mkdir(ctx.outputDir, { recursive: true });
  const props = await buildProps(ctx, "16:9", { withFootage: false, highlightWords: true });
  const output = path.join(ctx.outputDir, `${ctx.baseName}-sync-check.mp4`);
  await renderVideo(serveUrl ?? (await makeBundle()), props, output, { stage: "check-sync", scale: 0.5, crf: 28 });
  progress("check-sync", `done: ${path.basename(output)}`);
  return output;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  checkSync(loadJob()).catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
