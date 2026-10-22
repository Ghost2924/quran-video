# Quran Video Studio

Turn a Quran recitation recording into a finished, ready-to-post video — on your own computer, with no
paid services.

You drop in an audio file. The studio works out which surahs and ayahs are being recited, syncs the
Arabic text to the reciter's voice word by word, adds the English translation, lays it all over calm
nature footage, and renders:

- **1920×1080** (16:9) for YouTube
- **1080×1920** (9:16) for Shorts, Reels and TikTok
- a **thumbnail**, a **sync-check preview** and a **QA report**

Each phrase of Uthmani Arabic appears on screen exactly when the reciter starts saying it, with the
matching English underneath.

---

## Contents

- [How it works](#how-it-works)
- [Setup](#setup-one-time)
- [Making a video (the app)](#making-a-video-the-app)
- [Background footage](#background-footage)
- [Command line](#command-line)
- [Project layout](#project-layout)
- [Pipeline stages in detail](#pipeline-stages-in-detail)
- [Text integrity](#text-integrity)
- [Restyling](#restyling)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [Licensing notes](#licensing-notes)

---

## How it works

```mermaid
flowchart LR
    A[Recitation<br/>MP3 / WAV] --> B[Audio<br/>normalise + fades]
    B --> C[Detect<br/>which surahs & ayahs]
    C --> D[Text<br/>official Arabic + English]
    D --> E[Align<br/>word timings from voice]
    E --> F[Segment<br/>split into phrases]
    F --> G[Sync preview<br/>check timing]
    G --> H[Footage<br/>pick background clips]
    H --> I[Render<br/>16:9 + 9:16 MP4s]
```

In plain words:

1. **Audio** — the recording is evened out to a standard loudness, with a soft fade in and out.
2. **Detect** — a Quran-trained speech model listens to the recitation, and the transcript is matched
   against the whole Quran to find the exact passages (several surahs in a row work too). The
   transcript is only used to *identify* the passage; it is never shown on screen.
3. **Text** — the real Arabic text (King Fahd Complex, Hafs) and translation are loaded from trusted
   sources and cached. Nothing is ever generated or rewritten.
4. **Align** — a forced-alignment model finds when each word is spoken. It handles pauses for breath,
   repeated takes, and a swallowed "Ameen" or takbir at the edges.
5. **Segment** — words are grouped into short phrases at natural pauses and waqf (stop) marks, and the
   English is cut to match each Arabic phrase.
6. **Sync preview** — a quick low-res video where each word turns gold as it's recited, so you can check
   timing before the full render.
7. **Footage** — background clips are chosen from your own library, or from Pexels / Pixabay, and darkened
   so the text stays readable.
8. **Render** — [Remotion](https://www.remotion.dev/) (React-based video) renders the final videos.

The whole thing runs as a local web app (`npm run app`), or from the command line.

---

## Setup (one time)

### macOS

```bash
# 1. Tools
xcode-select --install          # Apple compiler tools (needed by the voice-sync package)
brew install node ffmpeg python@3.12

# 2. Project
git clone https://github.com/Ghost2924/quran-video.git
cd quran-video
npm install                     # also installs the fonts
npm run setup:python            # voice sync: creates .venv, installs torch + aligner (a few minutes)
```

### Windows

```powershell
winget install OpenJS.NodeJS.LTS Gyan.FFmpeg Python.Python.3.12
```

Also install **"Desktop development with C++"** from Visual Studio Build Tools, then run the same
`npm install` and `npm run setup:python` commands.

> The first video downloads the alignment model (~1.2 GB) once. After that everything runs offline,
> except text and stock-footage downloads.

---

## Making a video (the app)

```bash
npm run app
```

Open **http://localhost:3000** in your browser, then:

1. **Drop in the recitation.** Trim off any talk or dua before or after it. An isti'adha or basmala at the
   start is fine.
2. **Leave "Detect surahs and ayahs automatically" ticked.** It works out which surahs and ayahs are
   recited. Or untick it and choose the surah and ayahs yourself.
3. **Add the client logo** (optional — remembered for next time).
4. **Press Create video.** Progress shows live. When the **sync preview** appears, check it — each word
   turns gold as it's recited. The final MP4s, thumbnails and QA report follow.

### Fixing a video

| Problem | Fix on the job page |
|---|---|
| Wrong ayahs detected (usually the first or last ayah) | **Passages** → correct it → **Save & redo** |
| A phrase appears too early or late | **Phrases** → nudge its start time → **Save & re-render** |
| Want different words in bold | **Phrases** → add/remove `**bold**` markers in the English (the words themselves are locked) |
| Job is stuck or wrong | **Cancel** stops it |

Every job is kept in its own folder under `jobs/`, so you can come back and re-render later.

### Run the app in the background (macOS, optional)

`app/com.quranvideo.app.plist` is a launchd file that starts the app at login on port 3100 and restarts
it if it crashes. Edit the `WorkingDirectory` path to match your folder, then:

```bash
cp app/com.quranvideo.app.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.quranvideo.app.plist
```

Logs go to `~/Library/Logs/quran-video-app.log`.

---

## Background footage

The app picks clips in this order:

1. **Your footage library** — the `footage-library/` folder (or the Footage library tab in the app).
   Used by every video. Only add clips you have the rights to (Pexels, Pixabay, Mixkit and Videezy
   downloads are fine).
2. **Pexels / Pixabay search** — add a free API key under **Settings** in the app
   ([pexels.com/api](https://www.pexels.com/api/)).
3. **A plain dark background** if neither is available.

Clips tagged with people, animals, text, cities or vehicles are skipped automatically — but always watch
the result.

---

## Command line

Same pipeline, no browser.

Put `recitation.mp3`, `job.json` and an optional `logo.png` in `input/`. Example `job.json`:

```json
{
  "detect": true,
  "translation": "en.sahih",
  "formats": ["16:9", "9:16"],
  "footageKeywords": ["waterfall forest", "misty mountains", "night sky stars"],
  "theme": "default"
}
```

Instead of `"detect": true` you can give a single range (`"surah": 2, "ayahStart": 89, "ayahEnd": 92`)
or a list of passages:

```json
"passages": [{ "surah": 1, "ayahStart": 1, "ayahEnd": 7, "basmala": false }]
```

Then run:

```bash
npm run job -- input/job.json                       # everything
npm run job -- input/job.json --from check-sync     # resume after hand-editing work/segments.json
```

Each stage can also run on its own (reads/writes `work/`):
`npm run fetch-text`, `audio`, `detect`, `align`, `segment`, `check-sync`, `footage`, `render`
(`npm run render -- --prores` for ProRes).

Other commands:

| Command | What it does |
|---|---|
| `npm run studio` | Open Remotion Studio to preview/edit the video design |
| `npm test` | Text-integrity, matching, alignment and segmentation tests |
| `npm run typecheck` | TypeScript check |

### Outputs

```
output/{surah}-{from}-{to}-16x9.mp4
output/{surah}-{from}-{to}-9x16.mp4
output/{surah}-{from}-{to}-thumbnail.png
output/{surah}-{from}-{to}-sync-check.mp4
output/{surah}-{from}-{to}-report.json
```

### Phone / chat-agent bridge

`pipeline/phone-job.ts` drives the running app from the command line, so a chat agent can make videos
from audio sent to it by phone:

```bash
npx tsx pipeline/phone-job.ts start <audio> [--formats 16:9,9:16] [--no-logo]   # prints job id
npx tsx pipeline/phone-job.ts wait <id> [--max 90]      # call again while it says "running"
npx tsx pipeline/phone-job.ts fix <id> 2:255-257        # correct passages and re-run
npx tsx pipeline/phone-job.ts status <id>
```

Videos larger than the chat upload limit (`PHONE_MAX_MB`, default 45) also get a smaller `-phone.mp4` copy.

---

## Project layout

```
app/              Local web app: server.ts (API + job runner), index.html (UI), launchd plist
pipeline/         One script per stage, plus run-job.ts which runs them in order
  lib/            Shared code: Quran text, passage matching, integrity checks, timeline, Remotion helpers
  align.py        Forced alignment (Python)
  detect.py       Surah/ayah detection (Python)
src/              Remotion video: composition, Arabic/English lines, background, badges, logo
  theme.ts        All colours, fonts, sizes and layout — restyle here
data/quran/       Cached Quran text, translation and word-by-word glosses (verbatim from source)
public/fonts/     Fonts used in the video
footage-library/  Your own background clips (not in git)
jobs/             One folder per job from the app: input/, work/, output/, log (not in git)
cache/            Downloaded and pre-cropped footage (not in git)
tests/            Vitest tests
```

---

## Pipeline stages in detail

| Stage | What happens |
|---|---|
| **audio** | Two-pass loudnorm to -14 LUFS, 0.5s fade-in, 1.5s fade-out |
| **detect** | `pipeline/detect.py` transcribes with a Quran-tuned Whisper model (`tarteel-ai/whisper-base-ar-quran`, override with `DETECT_MODEL`). `pipeline/lib/match.ts` matches the transcript against the whole Quran → `work/passages.json` (surahs, ayah ranges, basmalas, isti'adha) |
| **text** | Arabic: King Fahd Complex (QPC) Hafs text from quran.com, drawn with the KFGQPC Uthmanic Hafs font (job option `arabicText: "tanzil"` switches to Tanzil Uthmani + Amiri). Translation from alquran.cloud. Word-by-word glosses from quran.com are used only to decide where to cut the English — never shown. All cached verbatim in `data/quran/text/` |
| **align** | `pipeline/align.py`: MMS forced alignment (ctc-forced-aligner) on the known text. Silero VAD snaps word starts only when it finds enough speech (it fails in reverberant mosques). Over-long words at passage edges (swallowed "Ameen"/takbir) are trimmed. Long gaps are checked for a **repeated take** so the phrase appears at the first take. Weak ayahs are re-aligned and flagged |
| **segment** | Phrases split at pauses > 350ms and at waqf marks weighted by kind (ۘ must stop … ۙ do not stop), 3–9 words. English cut to match each Arabic phrase using the word-by-word glosses (fallback: proportional at punctuation). Keyword bolding. Each phrase fades in 0.15s before its first word; the ayah-number sign (۝) follows each ayah's last phrase |
| **check-sync** | Half-resolution preview with word highlighting |
| **footage** | Library → Pexels → Pixabay. Clip changes every 1–3 ayahs / 15–25s. Pre-cropped to frame size and cached in `cache/footage/` |
| **render** | Remotion, H.264 CRF 16, BT.709, JPEG frames at quality 95, 30fps, AAC 256k; thumbnails |

---

## Text integrity

The Quran text is treated as sacred data — it is never generated, paraphrased or edited.

- The only transformations are moving the basmala that alquran.cloud prepends to ayah 1 into a separate
  field, and moving the ayah number quran.com appends to each QPC ayah into an `end` field. Both are
  tested byte-for-byte. The number is drawn after the ayah's last phrase exactly as the source wrote it.
- Every phrase must be a run of whole source words. This is re-checked before every render, including
  after hand edits. English uppercase is CSS only.
- Text marked `"mirror": true` in `data/quran/text/` came from an offline mirror and is re-fetched from
  alquran.cloud automatically on the next job.

---

## Restyling

Everything visual — colours, fonts, sizes, positions — is in `src/theme.ts`. Copy the default theme,
add it to `themes`, and it appears in the app's **Theme** menu (or set `"theme"` in `job.json`).

---

## Configuration

Copy `.env.example` to `.env`:

| Variable | Purpose |
|---|---|
| `PEXELS_API_KEY` | Stock footage search (also settable in the app's Settings) |
| `PIXABAY_API_KEY` | Second stock footage source |
| `REMOTION_BROWSER_EXECUTABLE` | Only if Remotion can't download its own headless Chrome |
| `PORT` | App port (default 3000) |
| `DETECT_MODEL` | Override the detection model |
| `PHONE_MAX_MB` | Size limit for phone-bridge videos (default 45) |

---

## Troubleshooting

- **"Port 3000 is already in use"** — the app is already running in another window. Close it, or run
  `kill $(lsof -t -i:3000)`.
- **Text out of sync in a reverberant mosque recording** — fix individual phrases under **Phrases** on
  the job page; the sync preview shows which ones are off.
- **Wrong first/last ayah detected** — correct it under **Passages** and press **Save & redo**.
- **No background footage** — add clips to `footage-library/` or a Pexels key in Settings.

---

## Licensing notes

- **Voice sync model:** ctc-forced-aligner and the MMS model are **CC-BY-NC 4.0 (non-commercial)**.
- **Detection model:** check the license of `tarteel-ai/whisper-base-ar-quran` on its Hugging Face page
  before commercial use; `DETECT_MODEL=openai/whisper-small` (MIT) is an alternative.
- **Saheeh International** translation is copyrighted — get permission or use Pickthall / Yusuf Ali for
  paid work.
- **Remotion** is free for individuals and companies of up to 3 people.
- **Fonts:** KFGQPC Hafs and the surah-name font come from the Quran.com frontend repository; the others
  are from the `@fontsource` packages.
