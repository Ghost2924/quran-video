# Quran Video Studio

Turn a recitation recording into finished videos on your own computer — phrase-by-phrase Uthmani
Arabic + English synced to the reciter's voice, over darkened nature footage, in 1920×1080 (YouTube)
and 1080×1920 (Shorts / Reels / TikTok). No paid services.

## One-time setup (macOS)

```bash
# 1. Tools
xcode-select --install          # Apple compiler tools (needed by the voice-sync package)
brew install node ffmpeg python@3.12

# 2. Project
cd ~/Downloads/quran-video
npm install                     # also installs the fonts
npm run setup:python            # voice sync: creates .venv, installs torch + aligner (a few minutes)
```

Windows: `winget install OpenJS.NodeJS.LTS Gyan.FFmpeg Python.Python.3.12`, plus "Desktop development
with C++" from Visual Studio Build Tools, then the same `npm` commands.

The first video downloads the alignment model (~1.2 GB) once.

## Make a video

```bash
npm run app
```

Open **http://localhost:3000**, then:

1. Drop in the recitation. Cut off any talk or dua before/after it; an isti'adha or basmala is fine.
2. Leave **Detect surahs and ayahs automatically** ticked — it works out which surahs and ayahs are
   recited, including several surahs in a row (e.g. Al-Fatihah then other surahs) in one video. Or untick
   it and pick the surah and ayahs yourself.
3. Optionally add the client logo (remembered for next time).
4. **Create video.** Watch progress live. When the **sync preview** appears, check it — each word turns
   gold while it's recited. The final MP4s, thumbnails and a QA report follow.

If detection got a passage wrong (usually the first or last ayah of a passage), fix it under **Passages**
on the job page and press **Save & redo**. **Cancel** stops a running job.

If a phrase shows too early or late, use **Phrases** on the job page: nudge its start time, then
**Save & re-render**. You can also add/remove `**bold**` markers in the English (the words themselves
are locked to the source).

### Background footage

The app uses, in order:

1. **Footage library** tab (`footage-library/` folder) — your own clips, used by every video.
   Only add clips you have rights to (Pexels, Pixabay, Mixkit, Videezy downloads are fine).
2. **Pexels / Pixabay** search — add a free API key under **Settings** (pexels.com/api).
3. Otherwise a plain dark background.

Clips with people, animals, text, cities or vehicles in their tags are skipped automatically, but
always watch the result.

## Command line (same pipeline, no UI)

Put `recitation.mp3`, `job.json` and optional `logo.png` in `input/`. In `job.json`, use either
`"detect": true`, or `"surah"/"ayahStart"/"ayahEnd"`, or a `"passages"` list
(`[{"surah": 1, "ayahStart": 1, "ayahEnd": 7, "basmala": false}, …]`). Then:

```bash
npm run job -- input/job.json                 # everything
npm run job -- input/job.json --from check-sync   # after hand-editing work/segments.json
```

Individual stages (each reads/writes `work/`): `npm run fetch-text`, `audio`, `detect`, `align`, `segment`,
`check-sync`, `footage`, `render` (`-- --prores` for ProRes). `npm run studio` opens Remotion Studio;
`npm test` runs the text-integrity and segmentation tests.

Outputs: `output/{surah}-{from}-{to}-16x9.mp4`, `-9x16.mp4`, `-thumbnail.png`, `-sync-check.mp4`, `-report.json`.

## How it works

| Stage | What happens |
|---|---|
| audio | Two-pass loudnorm to -14 LUFS, 0.5s fade-in, 1.5s fade-out |
| detect | `pipeline/detect.py` transcribes with a Quran-tuned Whisper model (`tarteel-ai/whisper-base-ar-quran`, override with `DETECT_MODEL`); `pipeline/lib/match.ts` matches the transcript against the whole Quran → `work/passages.json` (surahs, ayah ranges, basmalas, isti'adha). The transcript is only used to identify the passage — it is never shown |
| text | Arabic shown on screen: King Fahd Complex (QPC) Hafs text from quran.com, drawn with the KFGQPC Uthmanic Hafs font (job option `arabicText: "tanzil"` switches to Tanzil Uthmani + Amiri). Translation from alquran.cloud. Word-by-word glosses from quran.com are cached too, but only used to decide where to cut the English — never shown. All cached verbatim in `data/quran/text/` |
| align | `pipeline/align.py`: MMS forced alignment (ctc-forced-aligner) on the known text. Silero VAD snaps word starts only when it finds enough speech (it fails in reverberant mosques). Over-long words at passage edges (swallowed "Ameen"/takbir) are trimmed. Long gaps are checked for a **repeated take** (reciter stops for breath, then repeats) so the phrase appears at the first take. Weak ayahs are re-aligned and flagged |
| segment | Phrases split at pauses > 350ms and at waqf marks weighted by kind (ۘ must stop … ۙ do not stop), 3–9 words; English cut to match each Arabic phrase using the word-by-word glosses (fallback: proportional at punctuation); keyword bolding; each phrase fades in 0.15s before its first word; the ayah-number sign (۝) follows each ayah's last phrase |
| check-sync | Half-resolution preview with word highlighting |
| footage | Library → Pexels → Pixabay; clip change every 1–3 ayahs / 15–25s; pre-cropped to frame size; cached in `cache/footage/` |
| render | Remotion, H.264 CRF 16, BT.709, JPEG frames at quality 95, 30fps, AAC 256k; thumbnails |

## Text integrity

- Arabic and translation are never generated or edited. The only transformations are moving the
  basmala that alquran.cloud prepends to ayah 1 into a separate field, and moving the ayah number
  quran.com appends to each QPC ayah into an `end` field (both tested byte-for-byte). The number is
  drawn after the ayah's last phrase exactly as the source wrote it; the integrity check enforces this.
- Every phrase must be a run of whole source words; this is re-checked before every render, including
  after hand edits. English uppercase is CSS only.
- Text marked `"mirror": true` in `data/quran/text/` came from an offline mirror and is re-fetched from
  alquran.cloud automatically on the next job.

## Restyling

Everything visual is in `src/theme.ts`. Add a theme to `themes`; it appears in the app's Theme menu.

## Licensing notes

- **Voice sync model:** ctc-forced-aligner and the MMS model are **CC-BY-NC 4.0 (non-commercial)**.
- **Detection model:** check the license of `tarteel-ai/whisper-base-ar-quran` on its Hugging Face page
  before commercial use; `DETECT_MODEL=openai/whisper-small` (MIT) is an alternative.
- **Saheeh International** is copyrighted — get permission or use Pickthall / Yusuf Ali for paid work.
- Remotion is free for individuals and companies of up to 3 people.
- Fonts: KFGQPC Hafs and the surah-name font come from the Quran.com frontend repository; the others are
  from the `@fontsource` packages.
