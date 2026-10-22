import net from "node:net";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition, type Codec } from "@remotion/renderer";
import type { AspectRatio } from "../../src/theme.ts";
import type { RecitationProps } from "../../src/remotion/types.ts";
import { progress } from "./job.ts";

export const compositionId = (format: AspectRatio) => (format === "16:9" ? "Recitation-16x9" : "Recitation-9x16");
export const formatSuffix = (format: AspectRatio) => (format === "16:9" ? "16x9" : "9x16");
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? null;

/**
 * A free port for Remotion's internal file server. Left to itself Remotion starts searching at 3000,
 * which is the app's own port: while the app restarts, a render could take it.
 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

export async function makeBundle() {
  progress("render", "bundling compositions");
  return bundle({ entryPoint: path.resolve("src/index.ts") });
}

export async function renderVideo(
  serveUrl: string,
  props: RecitationProps,
  output: string,
  opts: { stage: string; codec?: Codec; scale?: number; crf?: number } = { stage: "render" },
) {
  const port = await freePort();
  const composition = await selectComposition({ serveUrl, id: compositionId(props.format), inputProps: props, browserExecutable, port });
  const codec = opts.codec ?? "h264";
  let last = -1;
  await renderMedia({
    composition,
    serveUrl,
    codec,
    outputLocation: output,
    inputProps: props,
    browserExecutable,
    port,
    scale: opts.scale ?? 1,
    ...(codec === "prores"
      ? { proResProfile: "hq" as const }
      : {
          crf: opts.crf ?? 16,
          audioCodec: "aac" as const,
          audioBitrate: "256k",
          pixelFormat: "yuv420p" as const,
          colorSpace: "bt709" as const,
        }),
    // Frames are captured as JPEG; at the default quality (80) thin tashkeel strokes smear.
    jpegQuality: 95,
    onProgress: ({ progress: p }) => {
      const pct = Math.floor(p * 100);
      if (pct >= last + 5) {
        last = pct;
        progress(opts.stage, `${path.basename(output)} ${pct}%`);
      }
    },
  });
}

export async function renderFrame(serveUrl: string, props: RecitationProps, output: string, frame: number) {
  const port = await freePort();
  const composition = await selectComposition({ serveUrl, id: compositionId(props.format), inputProps: props, browserExecutable, port });
  await renderStill({ composition, serveUrl, output, inputProps: props, frame: Math.min(frame, composition.durationInFrames - 1), browserExecutable, port });
}
