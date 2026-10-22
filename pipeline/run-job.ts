// Full pipeline: audio → detect passages → text → align → segment → sync preview → footage → render → report.
//
//   npm run job -- input/job.json [--prores] [--from <stage>]
//
// --from restarts at a stage and reuses earlier work/ files (e.g. after hand-editing segments.json:
// npm run job -- input/job.json --from check-sync).
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { align, type AlignmentMeta } from "./align.ts";
import { prepareAudio, type AudioInfo } from "./audio.ts";
import { checkSync } from "./check-sync.ts";
import { fetchFootage, type FootagePlan } from "./footage.ts";
import { fetchText } from "./fetch-text.ts";
import { loadJob, progress, workFile, type JobContext } from "./lib/job.ts";
import { ARABIC_EDITION, cachePath, describePassages, displayEdition, GLOSS_EDITION, loadSurahText } from "./lib/quran.ts";
import { detect } from "./detect.ts";
import { render } from "./render.ts";
import { segment } from "./segment.ts";

export const STAGES = ["audio", "detect", "text", "align", "segment", "check-sync", "footage", "render", "report"] as const;
type Stage = (typeof STAGES)[number];

async function ensureText(ctx: JobContext) {
  const { translation } = ctx.job;
  for (const surah of [...new Set(ctx.passages.map((p) => p.surah))]) {
    const cached = (edition: string) => existsSync(cachePath(surah, edition)) && loadSurahText(surah, edition);
    const shown = displayEdition(ctx.job);
    const a = cached(shown);
    const t = cached(translation);
    const extras = [ARABIC_EDITION, GLOSS_EDITION].every((e) => existsSync(cachePath(surah, e)));
    if (!a || !t || !extras || a.source.mirror || t.source.mirror) {
      progress("text", `fetching surah ${surah} (${shown} + ${translation})`);
      try {
        await fetchText(surah, translation);
      } catch (err: any) {
        if (!a || !t) throw new Error(`Could not fetch the Quran text (${err.cause?.message ?? err.message}). Check your internet connection.`);
        progress("text", "warning: alquran.cloud unreachable — using the cached mirror text");
      }
    }
    const arabic = loadSurahText(surah, shown);
    const english = loadSurahText(surah, translation);
    for (const p of ctx.passages.filter((p) => p.surah === surah)) {
      if (p.ayahEnd > arabic.ayahs.length) throw new Error(`Surah ${surah} has only ${arabic.ayahs.length} ayahs`);
    }
    for (const t of [arabic, english]) {
      if (t.source.mirror) progress("text", `warning: ${t.edition} text is from a mirror — re-fetch from alquran.cloud before delivery`);
    }
  }
  progress("text", `done: ${describePassages(ctx.passages)}`);
}

async function report(ctx: JobContext, outputs: string[]) {
  const read = async <T>(f: string): Promise<T | undefined> => JSON.parse(await readFile(workFile(ctx, f), "utf8").catch(() => "null")) ?? undefined;
  const audio = await read<AudioInfo>("audio.json");
  const meta = await read<AlignmentMeta>("alignment.meta.json");
  const footage = await read<FootagePlan>("footage.json");
  const r = {
    job: ctx.job,
    passages: ctx.passages,
    istiadha: ctx.istiadha,
    createdAt: new Date().toISOString(),
    outputs: outputs.map((o) => path.basename(o)),
    automatedChecks: {
      textIntegrity: "pass (checked before every render)",
      audioLufs: audio?.output.lufs,
      audioTruePeak: audio?.output.truePeak,
      audioOk: audio ? Math.abs(audio.output.lufs + 14) <= 1 && audio.output.truePeak <= -1 : false,
    },
    alignmentWarnings: meta?.warnings ?? [],
    footageWarnings: footage?.warnings ?? [],
    footageAttribution: (["16:9", "9:16"] as const).flatMap((f) =>
      (footage?.[f] ?? []).map((c) => ({ format: f, source: c.source, id: c.id, page: c.pageUrl, author: c.author })),
    ),
    manualChecklist: [
      "Spot-check 5 phrases: each appears within ~150ms of its first word",
      "Ayah label matches the ayah being recited",
      "No Arabic line overflows; diacritics not clipped",
      "No people, animals, text or logos in any clip",
      "Logo and surah badge don't overlap text in 9:16",
    ],
  };
  const file = path.join(ctx.outputDir, `${ctx.baseName}-report.json`);
  await writeFile(file, JSON.stringify(r, null, 1));
  progress("report", `done: ${path.basename(file)}`);
}

export async function runJob(initial: JobContext, opts: { prores?: boolean; from?: Stage } = {}) {
  let ctx = initial;
  const start = STAGES.indexOf(opts.from ?? STAGES[0]);
  if (start < 0) throw new Error(`Unknown stage. Use one of: ${STAGES.join(", ")}`);
  const outputs: string[] = [];
  const steps: Record<Stage, () => Promise<unknown>> = {
    audio: () => prepareAudio(ctx),
    detect: async () => {
      if (!ctx.job.detect) return progress("detect", `done: skipped — ${describePassages(ctx.passages)} chosen manually`);
      await detect(ctx);
      ctx = loadJob([ctx.jobFile]); // picks up work/passages.json (and the output name)
    },
    text: () => ensureText(ctx),
    align: () => align(ctx),
    segment: () => segment(ctx),
    "check-sync": async () => outputs.push(await checkSync(ctx)),
    footage: () => fetchFootage(ctx),
    render: async () => outputs.push(...(await render(ctx, { prores: opts.prores }))),
    report: () => report(ctx, outputs),
  };
  for (const stage of STAGES.slice(start)) {
    progress(stage, "start");
    await steps[stage]();
  }
  progress("job", "complete");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const fromIdx = process.argv.indexOf("--from");
  runJob(loadJob(), { prores: process.argv.includes("--prores"), from: fromIdx > 0 ? (process.argv[fromIdx + 1] as Stage) : undefined }).catch(
    (err) => {
      console.error(`::error:: ${err.message ?? err}`);
      process.exit(1);
    },
  );
}
