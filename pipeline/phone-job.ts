// Phone bridge: drive the local app's API from the command line, so a chat agent (Hermes) can make
// videos from audio sent to it. Needs `npm run app` running.
//
//   npx tsx pipeline/phone-job.ts start <audio> [--formats 16:9,9:16] [--no-logo]   → prints job id
//   npx tsx pipeline/phone-job.ts wait <id> [--max 90]       → waits up to --max seconds, prints status
//   npx tsx pipeline/phone-job.ts fix <id> 2:255-257[,3:1-5] [--istiadha]  → corrects passages, re-runs
//   npx tsx pipeline/phone-job.ts status <id>
//
// `wait` returns before the job finishes (so agent tool timeouts never kill it); call it again while it
// prints "state: running". When done it prints the final video paths, plus a "-phone.mp4" copy of any
// video over the chat upload limit (PHONE_MAX_MB, default 45).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const JOBS = path.resolve(import.meta.dirname, "..", "jobs");
const PHONE_MAX_MB = Number(process.env.PHONE_MAX_MB ?? 45);
const STAGE_NAMES: Record<string, string> = {
  audio: "Preparing audio",
  detect: "Finding surahs",
  text: "Loading text",
  align: "Syncing to voice",
  segment: "Building phrases",
  "check-sync": "Sync preview",
  footage: "Choosing footage",
  render: "Rendering",
  report: "Finishing",
};

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(`--${name}`);
const opt = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const positional = rest.filter((a, i) => !a.startsWith("--") && !rest[i - 1]?.match(/^--(formats|max)$/));

/** The app's URL: QURAN_APP_URL, else whichever of the usual ports answers /api/themes. */
let API: string | undefined;
async function findApp() {
  const candidates = process.env.QURAN_APP_URL ? [process.env.QURAN_APP_URL] : ["http://127.0.0.1:3100", "http://127.0.0.1:3000"];
  for (const url of candidates) {
    const ok = await fetch(`${url}/api/themes`, { signal: AbortSignal.timeout(3000) })
      .then((r) => r.ok && r.json())
      .then((b) => Array.isArray(b))
      .catch(() => false);
    if (ok) return url;
  }
  throw new Error(`Video app is not running (tried ${candidates.join(", ")}). Start it with: cd ${path.dirname(JOBS)} && PORT=3100 npm run app`);
}

async function api(p: string, init?: RequestInit) {
  API ??= await findApp();
  const res = await fetch(API + p, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status} on ${p}`);
  return body;
}

const fmtPassage = (p: { surah: number; ayahStart: number; ayahEnd: number }) => `${p.surah}:${p.ayahStart}-${p.ayahEnd}`;

async function start() {
  const audio = positional[0];
  if (!audio || !existsSync(audio)) throw new Error(`Audio file not found: ${audio}`);
  const formats = (opt("formats") ?? "16:9,9:16").split(",").map((s) => s.trim());
  const job = {
    detect: true,
    "includesIsti'adha": false,
    includesBasmala: false,
    translation: "en.sahih",
    arabicText: "qpc-hafs",
    formats,
    footageKeywords: ["waterfall forest", "rain jungle", "misty mountains", "ocean waves dark", "night sky stars"],
    theme: "default",
    prores: false,
    logo: !flag("no-logo"),
  };
  const r = await api("/api/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(job) });
  await api(`/api/jobs/${r.id}/audio?name=${encodeURIComponent(path.basename(audio))}`, { method: "PUT", body: readFileSync(audio) });
  await api(`/api/jobs/${r.id}/start`, { method: "POST", body: "{}" });
  console.log(`job: ${r.id}\nstate: running\nformats: ${formats.join(", ")}`);
}

/** Re-encode to fit the chat upload limit (720p for long videos). */
function phoneCopy(file: string): string {
  const out = file.replace(/\.mp4$/, "-phone.mp4");
  if (existsSync(out)) return out;
  const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
  const duration = Number(probe.stdout.trim()) || 60;
  const kbps = Math.floor((PHONE_MAX_MB * 8 * 1000 * 0.92) / duration) - 128;
  const vertical = file.includes("9x16");
  const scale = kbps < 2500 ? (vertical ? "scale=720:-2" : "scale=-2:720") : "scale=iw:ih";
  spawnSync("ffmpeg", ["-y", "-v", "error", "-i", file, "-vf", scale, "-c:v", "libx264", "-preset", "veryfast", "-b:v", `${Math.max(kbps, 300)}k`, "-maxrate", `${Math.max(kbps, 300) * 1.2}k`, "-bufsize", `${Math.max(kbps, 300) * 2}k`, "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out], { stdio: "inherit" });
  return out;
}

function report(d: any) {
  const lines = [`job: ${d.id}`, `state: ${d.state}`];
  if (d.stage) lines.push(`stage: ${STAGE_NAMES[d.stage] ?? d.stage}`);
  if (d.passages?.length) lines.push(`passages${d.detected ? " (detected)" : ""}: ${d.passages.map(fmtPassage).join(", ")}${d.istiadha ? " (with isti'adha)" : ""}`);
  if (d.state === "failed") lines.push(`error: ${d.error ?? "unknown"}`);
  if (d.state === "done") {
    const outDir = path.join(JOBS, d.id, "output");
    const videos = (d.outputs as string[]).filter((f) => /-(16x9|9x16)\.mp4$/.test(f)).map((f) => path.join(outDir, f));
    lines.push("videos:");
    for (const v of videos) {
      const mb = statSync(v).size / 1e6;
      const send = mb > PHONE_MAX_MB ? phoneCopy(v) : v;
      lines.push(`  ${send}  (${(statSync(send).size / 1e6).toFixed(1)} MB${send !== v ? `, phone copy; full ${mb.toFixed(0)} MB at ${v}` : ""})`);
    }
    const thumbs = (d.outputs as string[]).filter((f) => f.endsWith(".png")).map((f) => path.join(outDir, f));
    if (thumbs.length) lines.push("thumbnails:", ...thumbs.map((t) => `  ${t}`));
  }
  console.log(lines.join("\n"));
}

async function wait() {
  const id = positional[0];
  const max = Number(opt("max") ?? 90) * 1000;
  const t0 = Date.now();
  let d = await api(`/api/jobs/${id}`);
  while ((d.state === "running" || d.state === "queued") && Date.now() - t0 < max) {
    await new Promise((r) => setTimeout(r, 5000));
    d = await api(`/api/jobs/${id}`);
  }
  report(d);
}

/** "2:255-257,3:1-5" → passages. Basmala assumed before ayah 1 (except Al-Fatihah and At-Tawbah). */
function parsePassages(spec: string) {
  return spec.split(/[,\s]+/).filter(Boolean).map((p) => {
    const m = /^(\d+):(\d+)(?:-(\d+))?$/.exec(p);
    if (!m) throw new Error(`Bad passage "${p}" — use surah:start-end, e.g. 2:255-257`);
    const [surah, ayahStart, ayahEnd] = [Number(m[1]), Number(m[2]), Number(m[3] ?? m[2])];
    return { surah, ayahStart, ayahEnd, basmala: ayahStart === 1 && surah !== 1 && surah !== 9 };
  });
}

async function fix() {
  const [id, ...spec] = positional;
  const passages = parsePassages(spec.join(","));
  const d = await api(`/api/jobs/${id}`);
  if (d.state === "running" || d.state === "queued") {
    await api(`/api/jobs/${id}/cancel`, { method: "POST" });
    for (let i = 0; i < 30 && (await api(`/api/jobs/${id}`)).running; i++) await new Promise((r) => setTimeout(r, 1000));
  }
  const istiadha = flag("istiadha") || (!flag("no-istiadha") && Boolean(d.istiadha));
  await api(`/api/jobs/${id}/passages`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ passages, istiadha }) });
  await api(`/api/jobs/${id}/start`, { method: "POST", body: JSON.stringify({ from: "text" }) });
  console.log(`job: ${id}\nstate: running\npassages: ${passages.map(fmtPassage).join(", ")}`);
}

try {
  if (cmd === "start") await start();
  else if (cmd === "wait") await wait();
  else if (cmd === "status") report(await api(`/api/jobs/${positional[0]}`));
  else if (cmd === "fix") await fix();
  else throw new Error("Usage: phone-job.ts start <audio> | wait <id> | status <id> | fix <id> <surah:start-end,...>");
} catch (err: any) {
  console.error(`error: ${err.message}`);
  process.exit(1);
}
