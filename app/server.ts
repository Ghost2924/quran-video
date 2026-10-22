// Local web app: upload a recitation, pick the passage, get the videos.
//
//   npm run app        → http://localhost:3000
//
// Only listens on 127.0.0.1. Each job lives in jobs/<id>/{input,work,output}; jobs run one at a time
// (they share public/job/ for render assets).
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, existsSync, readdirSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { pythonBin } from "../pipeline/align.ts";
import { LIBRARY } from "../pipeline/footage.ts";
import { checkAllSegments } from "../pipeline/lib/integrity.ts";
import { validateJob, type Job, type Passage } from "../pipeline/lib/job.ts";
import { displayEdition } from "../pipeline/lib/quran.ts";
import { STAGES } from "../pipeline/run-job.ts";
import { getTheme, themes } from "../src/theme.ts";
import { leadInSec } from "../pipeline/lib/timeline.ts";
import type { Segment } from "../src/remotion/types.ts";

const ROOT = process.cwd();
const JOBS = path.resolve("jobs");
const APP_DATA = path.resolve("app-data");
const DEFAULT_LOGO = path.join(APP_DATA, "default-logo.png");
const PORT = Number(process.env.PORT ?? 3000);
const require = createRequire(import.meta.url);
const TSX_CLI = require.resolve("tsx/cli");

type State = "draft" | "queued" | "running" | "done" | "failed";
interface JobRecord {
  id: string;
  createdAt: string;
  state: State;
  stage?: string;
  stages: Record<string, "pending" | "running" | "done">;
  error?: string;
  job: Job;
}

const records = new Map<string, JobRecord>();
const listeners = new Map<string, Set<http.ServerResponse>>();
const queue: Array<{ id: string; from?: string }> = [];
let running: string | undefined;
let runningChild: ReturnType<typeof spawn> | undefined;
let cancelled = false;

const jobDir = (id: string, ...p: string[]) => path.join(JOBS, id, ...p);
const save = (r: JobRecord) => writeFile(jobDir(r.id, "status.json"), JSON.stringify(r, null, 1));

function emit(id: string, event: string, data: unknown) {
  for (const res of listeners.get(id) ?? []) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function loadRecords() {
  await mkdir(JOBS, { recursive: true });
  for (const id of await readdir(JOBS)) {
    try {
      const r: JobRecord = JSON.parse(await readFile(jobDir(id, "status.json"), "utf8"));
      if (r.state === "running" || r.state === "queued") r.state = "failed", (r.error = "Interrupted (app was restarted). Press Retry.");
      records.set(id, r);
    } catch {
      /* not a job folder */
    }
  }
}

// ------------------------------------------------------------------ runner

function pump() {
  if (running || !queue.length) return;
  const { id, from } = queue.shift()!;
  const r = records.get(id)!;
  running = id;
  r.state = "running";
  r.error = undefined;
  const startIdx = from ? STAGES.indexOf(from as (typeof STAGES)[number]) : 0;
  STAGES.forEach((s, i) => {
    if (i >= startIdx) r.stages[s] = "pending";
  });
  save(r);
  emit(id, "status", r);

  const args = [TSX_CLI, "pipeline/run-job.ts", jobDir(id, "input", "job.json"), ...(from ? ["--from", from] : []), ...(r.job.prores ? ["--prores"] : [])];
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, WORK_DIR: jobDir(id, "work"), OUTPUT_DIR: jobDir(id, "output") },
    detached: process.platform !== "win32", // own process group, so Cancel also stops Chrome/ffmpeg children
  });
  runningChild = child;
  cancelled = false;
  const log = createWriteStream(jobDir(id, "log.txt"), { flags: from ? "a" : "w" });
  let buf = "";
  let lastError = "";
  const onData = (d: Buffer) => {
    log.write(d);
    buf += d.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop()!;
    for (const line of lines) {
      if (/Detected differing memory|Memory reported by|--memory flag|lower amount of memory/.test(line)) continue;
      const m = /^::([\w-]+):: (.*)$/.exec(line);
      if (m) {
        const [, stage, msg] = m;
        if (stage === "error") lastError = msg;
        if (r.stages[stage] !== undefined) {
          if (msg === "start") {
            r.stage = stage;
            r.stages[stage] = "running";
          } else if (msg.startsWith("done")) r.stages[stage] = "done";
          emit(id, "status", r);
        }
      } else if (/Error|error:/.test(line)) lastError ||= line;
      emit(id, "log", line);
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("close", async (code) => {
    log.end();
    r.state = code === 0 ? "done" : "failed";
    if (code === 0) for (const s of STAGES) r.stages[s] = "done";
    else r.error = cancelled ? "Cancelled." : lastError || `Pipeline exited with code ${code}`;
    r.stage = undefined;
    await save(r);
    emit(id, "status", r);
    running = undefined;
    runningChild = undefined;
    pump();
  });
}

// ------------------------------------------------------------------ helpers

const send = (res: http.ServerResponse, status: number, body: unknown, type = "application/json") => {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : (body as string));
};
const readBody = async (req: http.IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};
const safeName = (name: string) => path.basename(name).replace(/[^\w.\- ]+/g, "_");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Static file with HTTP Range support (needed for video seeking). */
async function serveFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, download = false) {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return send(res, 404, { error: "Not found" });
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const headers: Record<string, string | number> = { "Content-Type": type, "Accept-Ranges": "bytes" };
  if (download) headers["Content-Disposition"] = `attachment; filename="${path.basename(file)}"`;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (range) {
    const start = range[1] ? Number(range[1]) : info.size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${info.size}`, "Content-Length": end - start + 1 });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, "Content-Length": info.size });
  createReadStream(file).pipe(res);
}

function check(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { stdio: "ignore" });
    c.on("error", () => resolve(false));
    c.on("close", (code) => resolve(code === 0));
  });
}

async function setupStatus() {
  const library = existsSync(LIBRARY) ? (await readdir(LIBRARY)).filter((f) => /\.(mp4|mov|m4v|webm)$/i.test(f)) : [];
  return {
    ffmpeg: await check("ffmpeg", ["-version"]),
    aligner: await check(pythonBin(), ["-c", "import torch, ctc_forced_aligner, silero_vad"]),
    fonts: existsSync("public/fonts/UthmanicHafs.woff2"),
    pexels: Boolean(process.env.PEXELS_API_KEY),
    pixabay: Boolean(process.env.PIXABAY_API_KEY),
    libraryClips: library.length,
    defaultLogo: existsSync(DEFAULT_LOGO),
    busy: running,
    queued: queue.length,
  };
}

async function setEnv(key: string, value: string) {
  const file = path.resolve(".env");
  const lines = existsSync(file) ? (await readFile(file, "utf8")).split("\n").filter((l) => !l.startsWith(`${key}=`)) : [];
  if (value) lines.push(`${key}=${value}`);
  await writeFile(file, lines.filter((l, i) => l || i < lines.length - 1).join("\n") + "\n");
  if (value) process.env[key] = value;
  else delete process.env[key];
}

/** Passages for a job: chosen manually, or detected (work/passages.json) — empty while detecting. */
function passagesOf(r: JobRecord): { passages: Passage[]; istiadha: boolean; detected: boolean } {
  if (r.job.passages?.length) return { passages: r.job.passages, istiadha: r.job["includesIsti'adha"], detected: false };
  if (r.job.detect) {
    try {
      const d = JSON.parse(readFileSync(jobDir(r.id, "work", "passages.json"), "utf8"));
      return { passages: d.passages, istiadha: d.istiadha, detected: true };
    } catch {
      return { passages: [], istiadha: false, detected: true };
    }
  }
  const j = r.job;
  return { passages: [{ surah: j.surah!, ayahStart: j.ayahStart!, ayahEnd: j.ayahEnd!, basmala: j.includesBasmala }], istiadha: j["includesIsti'adha"], detected: false };
}

async function jobDetail(r: JobRecord) {
  const outDir = jobDir(r.id, "output");
  const outputs = existsSync(outDir) ? (await readdir(outDir)).filter((f) => !f.startsWith(".")).sort() : [];
  const read = async (f: string) => JSON.parse(await readFile(f, "utf8").catch(() => "null"));
  const report = outputs.find((f) => f.endsWith("-report.json"));
  const inputFiles = existsSync(jobDir(r.id, "input")) ? await readdir(jobDir(r.id, "input")) : [];
  return {
    ...r,
    ...passagesOf(r),
    running: running === r.id,
    /** Seconds of intro before the recitation starts in the final video (segment times are on the audio timeline). */
    leadIn: (() => {
      try {
        return leadInSec(getTheme(r.job.theme));
      } catch {
        return 0;
      }
    })(),
    inputs: inputFiles,
    outputs,
    report: report ? await read(path.join(outDir, report)) : null,
    segments: await read(jobDir(r.id, "work", "segments.json")),
    alignmentMeta: await read(jobDir(r.id, "work", "alignment.meta.json")),
    log: (await readFile(jobDir(r.id, "log.txt"), "utf8").catch(() => ""))
      .split("\n")
      .filter((l) => !/Detected differing memory|Memory reported by|--memory flag|lower amount of memory/.test(l))
      .slice(-300)
      .join("\n"),
  };
}

// ------------------------------------------------------------------ routes

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? "GET";

  if (method === "GET" && url.pathname === "/") return serveFile(req, res, path.resolve("app/index.html"));
  if (method === "GET" && parts[0] === "fonts") return serveFile(req, res, path.resolve("public/fonts", safeName(parts[1] ?? "")));

  if (parts[0] === "api") {
    const [, a, id, b] = parts;

    if (a === "status" && method === "GET") return send(res, 200, await setupStatus());
    if (a === "chapters" && method === "GET") return serveFile(req, res, path.resolve("data/quran/chapters.json"));
    if (a === "themes" && method === "GET") return send(res, 200, Object.keys(themes));

    if (a === "settings" && method === "POST") {
      const body = JSON.parse(await readBody(req));
      if (typeof body.pexelsKey === "string") await setEnv("PEXELS_API_KEY", body.pexelsKey.trim());
      if (typeof body.pixabayKey === "string") await setEnv("PIXABAY_API_KEY", body.pixabayKey.trim());
      return send(res, 200, await setupStatus());
    }

    if (a === "default-logo") {
      if (method === "GET") return serveFile(req, res, DEFAULT_LOGO);
      if (method === "PUT") {
        await mkdir(APP_DATA, { recursive: true });
        await pipeline(req, createWriteStream(DEFAULT_LOGO));
        return send(res, 200, { ok: true });
      }
      if (method === "DELETE") {
        await rm(DEFAULT_LOGO, { force: true });
        return send(res, 200, { ok: true });
      }
    }

    if (a === "library") {
      await mkdir(LIBRARY, { recursive: true });
      if (method === "GET" && !id) {
        const files = (await readdir(LIBRARY)).filter((f) => /\.(mp4|mov|m4v|webm)$/i.test(f));
        return send(res, 200, await Promise.all(files.map(async (f) => ({ name: f, size: (await stat(path.join(LIBRARY, f))).size }))));
      }
      if (method === "GET" && id) return serveFile(req, res, path.join(LIBRARY, safeName(id)));
      if (method === "PUT" && id) {
        if (!/\.(mp4|mov|m4v|webm)$/i.test(id)) return send(res, 400, { error: "Upload .mp4, .mov, .m4v or .webm files" });
        await pipeline(req, createWriteStream(path.join(LIBRARY, safeName(id))));
        return send(res, 200, { ok: true });
      }
      if (method === "DELETE" && id) {
        await rm(path.join(LIBRARY, safeName(id)), { force: true });
        return send(res, 200, { ok: true });
      }
    }

    if (a === "jobs") {
      if (method === "GET" && !id) {
        const list = [...records.values()].sort((x, y) => y.createdAt.localeCompare(x.createdAt));
        const thumbOf = (id: string) => {
          try {
            return readdirSync(jobDir(id, "output")).find((f) => f.endsWith("-thumbnail.png"));
          } catch {
            return undefined;
          }
        };
        return send(res, 200, list.map((r) => ({ ...r, ...passagesOf(r), thumb: thumbOf(r.id) })));
      }
      if (method === "POST" && !id) {
        const job: Job = JSON.parse(await readBody(req));
        try {
          validateJob(job);
        } catch (err: any) {
          return send(res, 400, { error: err.message });
        }
        const newId = `${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}-${job.detect ? "auto" : `${job.surah}-${job.ayahStart}-${job.ayahEnd}`}`;
        await mkdir(jobDir(newId, "input"), { recursive: true });
        await writeFile(jobDir(newId, "input", "job.json"), JSON.stringify(job, null, 1));
        const r: JobRecord = { id: newId, createdAt: new Date().toISOString(), state: "draft", stages: Object.fromEntries(STAGES.map((s) => [s, "pending"])), job };
        records.set(newId, r);
        await save(r);
        return send(res, 200, r);
      }

      const r = id ? records.get(id) : undefined;
      if (!r) return send(res, 404, { error: "Unknown job" });

      if (method === "GET" && !b) return send(res, 200, await jobDetail(r));

      if (method === "PUT" && b === "audio") {
        const name = safeName(url.searchParams.get("name") ?? "recitation.mp3");
        const ext = path.extname(name).toLowerCase() || ".mp3";
        await pipeline(req, createWriteStream(jobDir(r.id, "input", `recitation${ext}`)));
        r.job.audio = `recitation${ext}`;
        await writeFile(jobDir(r.id, "input", "job.json"), JSON.stringify(r.job, null, 1));
        await save(r);
        return send(res, 200, { ok: true });
      }
      if (method === "PUT" && b === "background") {
        // One still picture instead of footage clips. iPhone HEIC photos are converted to JPEG (macOS sips).
        const ext = path.extname(safeName(url.searchParams.get("name") ?? "background.jpg")).toLowerCase();
        for (const f of await readdir(jobDir(r.id, "input"))) if (/^background\./i.test(f)) await rm(jobDir(r.id, "input", f));
        const heic = ext === ".heic" || ext === ".heif";
        const dest = jobDir(r.id, "input", heic ? "upload.heic" : `background${[".png", ".webp"].includes(ext) ? ext : ".jpg"}`);
        await pipeline(req, createWriteStream(dest));
        if (heic) {
          const code = await new Promise<number>((done) =>
            spawn("sips", ["-s", "format", "jpeg", dest, "--out", jobDir(r.id, "input", "background.jpg")]).on("close", (c) => done(c ?? 1)),
          );
          await rm(dest, { force: true });
          if (code !== 0) return send(res, 400, { error: "Could not read that photo — try a JPG or PNG" });
        }
        return send(res, 200, { ok: true });
      }
      if (method === "PUT" && b === "logo") {
        await pipeline(req, createWriteStream(jobDir(r.id, "input", "logo.png")));
        if (url.searchParams.get("remember") === "1") {
          await mkdir(APP_DATA, { recursive: true });
          await copyFile(jobDir(r.id, "input", "logo.png"), DEFAULT_LOGO);
        }
        return send(res, 200, { ok: true });
      }

      if (method === "POST" && b === "start") {
        if (running === r.id || queue.some((q) => q.id === r.id)) return send(res, 409, { error: "Already running" });
        const { from } = JSON.parse((await readBody(req)) || "{}");
        if (!r.job.audio) return send(res, 400, { error: "Upload the recitation audio first" });
        if (r.job.logo !== false && !existsSync(jobDir(r.id, "input", "logo.png")) && existsSync(DEFAULT_LOGO)) await copyFile(DEFAULT_LOGO, jobDir(r.id, "input", "logo.png"));
        r.state = "queued";
        await save(r);
        queue.push({ id: r.id, from });
        emit(r.id, "status", r);
        pump();
        return send(res, 200, r);
      }

      if (method === "POST" && b === "cancel") {
        const q = queue.findIndex((x) => x.id === r.id);
        if (q >= 0) {
          queue.splice(q, 1);
          r.state = "failed";
          r.error = "Cancelled.";
          await save(r);
          emit(r.id, "status", r);
        } else if (running === r.id && runningChild?.pid) {
          cancelled = true;
          try {
            if (process.platform === "win32") runningChild.kill();
            else process.kill(-runningChild.pid, "SIGTERM");
          } catch {
            runningChild.kill();
          }
        }
        return send(res, 200, { ok: true });
      }

      if (method === "PUT" && b === "passages") {
        if (running === r.id) return send(res, 409, { error: "Wait for the job to finish" });
        const body: { passages: Passage[]; istiadha: boolean } = JSON.parse(await readBody(req));
        const job: Job = { ...r.job, detect: false, passages: body.passages, "includesIsti'adha": Boolean(body.istiadha) };
        try {
          validateJob(job);
        } catch (err: any) {
          return send(res, 400, { error: err.message });
        }
        r.job = job;
        await writeFile(jobDir(r.id, "input", "job.json"), JSON.stringify(job, null, 1));
        await save(r);
        return send(res, 200, { ok: true });
      }

      if (method === "PUT" && b === "segments") {
        if (running === r.id) return send(res, 409, { error: "Wait for the job to finish" });
        const segments: Segment[] = JSON.parse(await readBody(req));
        const problems = checkAllSegments(segments, r.job.translation, { requireComplete: true }, displayEdition(r.job));
        if (problems.length) return send(res, 400, { error: problems.join("\n") });
        await writeFile(jobDir(r.id, "work", "segments.json"), JSON.stringify(segments, null, 1));
        return send(res, 200, { ok: true });
      }

      if (method === "DELETE" && !b) {
        if (running === r.id) return send(res, 409, { error: "Job is running" });
        await rm(jobDir(r.id), { recursive: true, force: true });
        records.delete(r.id);
        return send(res, 200, { ok: true });
      }

      if (method === "GET" && b === "events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.write(`event: status\ndata: ${JSON.stringify(r)}\n\n`);
        const set = listeners.get(r.id) ?? new Set();
        set.add(res);
        listeners.set(r.id, set);
        req.on("close", () => set.delete(res));
        return;
      }

      if (method === "GET" && b === "output") {
        const file = jobDir(r.id, "output", safeName(parts[4] ?? ""));
        return serveFile(req, res, file, url.searchParams.get("download") === "1");
      }
    }
    return send(res, 404, { error: "Not found" });
  }
  send(res, 404, "Not found", "text/plain");
}

await loadRecords();
http
  .createServer((req, res) =>
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: String(err.message ?? err) });
    }),
  )
  .on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(`\n  Port ${PORT} is already in use — the app (or an old copy of it) is probably still running.`);
      console.error(`  Close the other Terminal window running it, or run:  kill $(lsof -t -i:${PORT})  and try again.\n`);
    } else console.error(err);
    process.exit(1);
  })
  .listen(PORT, "127.0.0.1", () => console.log(`\n  Quran Video Studio → http://localhost:${PORT}\n`));
