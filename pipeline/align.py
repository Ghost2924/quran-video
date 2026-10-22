#!/usr/bin/env python3
"""Stage 2 — word-level forced alignment of a recitation against its known text.

Called by pipeline/align.ts, which writes the input file:

    python pipeline/align.py work/align-input.json work/alignment.json

Input  {audio, words: [{ayah, wordIndex, text}], prefix: [{label, text}]}
Output alignment.json       [{ayah, wordIndex, text, start, end, score}]
       alignment.meta.json  {prefix, warnings, speech, model, device, ...}

Uses ctc-forced-aligner (MMS) + silero-vad. The display text is only read here, never changed:
a stripped copy (no tashkeel / Quranic marks) is fed to the aligner and results are mapped back
to the original words by index.
"""
import json
import math
import os
import re
import sys
import unicodedata

# Apple GPU (MPS): run any operation it lacks on the CPU instead of failing. Must be set before torch loads.
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

# ---------------------------------------------------------------- text normalization (aligner only)

# Harakat, tanween, shadda, sukun, Quranic annotation marks, small high/low letters, tatweel.
_STRIP = re.compile(r"[\u0610-\u061A\u064B-\u065F\u06D6-\u06ED\u0640\u08D3-\u08FF]")
_MAP = {
    "\u0671": "\u0627",  # alef wasla -> alef
    "\u0670": "\u0627",  # superscript (dagger) alef -> alef (it is pronounced)
    "\u0622": "\u0627",  # alef madda -> alef
    "\u0623": "\u0627",
    "\u0625": "\u0627",
}
ISTIADHA = "\u0627\u0639\u0648\u0630 \u0628\u0627\u0644\u0644\u0647 \u0645\u0646 \u0627\u0644\u0634\u064A\u0637\u0627\u0646 \u0627\u0644\u0631\u062C\u064A\u0645"


def normalize(word: str) -> str:
    """Aligner-only form of a display word. Empty string = nothing pronounceable (e.g. a waqf mark)."""
    w = unicodedata.normalize("NFC", word)
    w = "".join(_MAP.get(c, c) for c in w)
    w = _STRIP.sub("", w)
    return "".join(c for c in w if "\u0621" <= c <= "\u064A")


# ---------------------------------------------------------------- alignment


def align_tokens(emissions, stride, words, tokenizer, frame_offset=0):
    """Align `words` (normalized strings) to `emissions`. Returns [{start, end, score}] per word."""
    from ctc_forced_aligner import get_alignments, get_spans, postprocess_results, preprocess_text

    tokens_starred, text_starred = preprocess_text(" ".join(words), romanize=True, language="ara")
    if len(text_starred) != 2 * len(words) or any(t.strip() == "" for t in tokens_starred[1::2]):
        raise ValueError("romanization changed the word count")
    segments, scores, blank = get_alignments(emissions, tokens_starred, tokenizer)
    spans = get_spans(tokens_starred, segments, blank)
    results = postprocess_results(text_starred, spans, stride, scores)
    off = frame_offset * stride / 1000
    return [{"start": r["start"] + off, "end": r["end"] + off, "score": float(r["score"])} for r in results]


def speech_regions(waveform):
    try:
        from silero_vad import get_speech_timestamps, load_silero_vad
    except ImportError:
        return None
    model = load_silero_vad()
    ts = get_speech_timestamps(waveform.float().cpu(), model, sampling_rate=16000, return_seconds=True, min_silence_duration_ms=150)
    return [(float(t["start"]), float(t["end"])) for t in ts]


def usable_regions(regions, duration):
    """VAD regions, or None when they cover too little of the file to be trusted.

    In a reverberant room (a mosque) silero often finds almost no speech; snapping word starts to
    such regions would push them late."""
    if not regions or duration <= 0:
        return None
    covered = sum(b - a for a, b in regions)
    return regions if covered >= 0.35 * duration else None


def snap_to_speech(start, end, regions):
    """If a word starts in silence, move its start to the next speech onset (if that is before its end)."""
    if not regions:
        return start
    for a, b in regions:
        if a <= start < b:
            return start
        if a > start:
            return a if a < end else start
    return start


# A word longer than this is absorbing a pause, an "Ameen" or a takbir next to it.
def max_word_sec(norm_word):
    return 1.5 + 0.35 * len(norm_word)


REPEAT_GAP = 1.5  # seconds between two consecutive words before we look for a repeated take
REPEAT_WORDS = 4


def mean(xs):
    return sum(xs) / len(xs) if xs else float("-inf")


def find_first_takes(spec, out, emissions, stride, tokenizer):
    """Reciters often stop for breath mid-sentence, then go back and repeat a few words. The forced
    alignment keeps the last take, so the phrase would appear seconds after the reciter began it.

    For every long gap inside a passage, align the next few words inside the gap. If they fit
    clearly better than the previous few words do, the gap holds an earlier take of them:
    return {word index: earlier start}."""
    found = {}
    timed = [i for i, w in enumerate(spec["words"]) if out[i] and not w.get("hidden")]
    for a, b in zip(timed, timed[1:]):
        wa, wb = spec["words"][a], spec["words"][b]
        if wa.get("passage", 0) != wb.get("passage", 0):
            continue
        lo, hi = out[a]["end"] + 0.05, out[b]["start"] - 0.05
        if hi - lo < REPEAT_GAP:
            continue
        after = [i for i in timed if i >= b and spec["words"][i].get("passage", 0) == wb.get("passage", 0)][:REPEAT_WORDS]
        before = [i for i in timed if i <= a and spec["words"][i].get("passage", 0) == wa.get("passage", 0)][-REPEAT_WORDS:]
        f0, f1 = int(lo * 1000 / stride), int(math.ceil(hi * 1000 / stride))
        try:
            nxt = align_tokens(emissions[f0:f1], stride, [normalize(spec["words"][i]["text"]) for i in after], tokenizer, f0)
            prv = align_tokens(emissions[f0:f1], stride, [normalize(spec["words"][i]["text"]) for i in before], tokenizer, f0)
        except Exception:
            continue
        n, p = mean([t["score"] for t in nxt]), mean([t["score"] for t in prv])
        if n > -0.5 and n > p + 0.25:
            found[b] = round(nxt[0]["start"], 3)
            print(f"::align:: repeated take at {nxt[0]['start']:.1f}s (score {n:.2f} vs {p:.2f})", flush=True)
    return found


def main(input_path, output_path):
    import torch
    from ctc_forced_aligner import generate_emissions, load_alignment_model, load_audio

    spec = json.load(open(input_path, encoding="utf-8"))
    device = os.environ.get("ALIGN_DEVICE") or (
        "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
    )
    print(f"::align:: loading model on {device}", flush=True)
    model, tokenizer = load_alignment_model(device, dtype=torch.float16 if device == "cuda" else torch.float32)
    waveform = load_audio(spec["audio"], model.dtype, "cpu")
    duration = waveform.shape[0] / 16000

    print(f"::align:: computing emissions for {duration:.1f}s of audio", flush=True)
    try:
        emissions, stride = generate_emissions(model, waveform.to(device), batch_size=4)
    except RuntimeError as err:  # e.g. the Apple GPU runs out of memory on a very long file
        if device == "cpu":
            raise
        print(f"::align:: {device} failed ({err}); retrying on cpu", flush=True)
        device = "cpu"
        model = model.to(device)
        emissions, stride = generate_emissions(model, waveform, batch_size=4)
    # The alignment itself runs on the CPU; move the emissions there once instead of per ayah.
    emissions = emissions.cpu()

    # Build the aligner word list: prefix words, then every pronounceable display word.
    entries = []  # (kind, ref, normalized)
    for p in spec.get("prefix", []):
        text = ISTIADHA if p["label"] == "istiadha" else p["text"]
        for w in text.split(" "):
            n = normalize(w)
            if n:
                entries.append(("prefix", p["label"], n))
    for i, w in enumerate(spec["words"]):
        n = normalize(w["text"])
        if n:
            entries.append(("word", i, n))

    print(f"::align:: aligning {len(entries)} words", flush=True)
    timed = align_tokens(emissions, stride, [e[2] for e in entries], tokenizer)

    regions = usable_regions(speech_regions(waveform), duration)
    out = [None] * len(spec["words"])
    prefix_times = {}
    for (kind, ref, _), t in zip(entries, timed):
        start = snap_to_speech(t["start"], t["end"], regions)
        if kind == "prefix":
            a, b = prefix_times.get(ref, (start, t["end"]))
            prefix_times[ref] = (min(a, start), max(b, t["end"]))
        else:
            out[ref] = {"start": start, "end": t["end"], "score": t["score"]}

    warnings = []

    # Per-ayah quality check; re-align suspicious ayahs inside their own window.
    by_ayah = {}
    for i, w in enumerate(spec["words"]):
        if not w.get("hidden"):
            by_ayah.setdefault((w.get("passage", 0), w.get("surah", 0), w["ayah"]), []).append(i)
    for (_passage, surah, ayah), idxs in by_ayah.items():
        timed_idx = [i for i in idxs if out[i]]
        if not timed_idx:
            continue
        gaps = [out[b]["start"] - out[a]["end"] for a, b in zip(timed_idx, timed_idx[1:])]
        mean_score = sum(out[i]["score"] for i in timed_idx) / len(timed_idx)
        long_word = max(out[i]["end"] - out[i]["start"] for i in timed_idx)
        if max(gaps, default=0) > 2.0 or long_word > 4.0 or mean_score < -2.0:
            before = [out[i]["end"] for i in range(timed_idx[0]) if out[i]]
            after = [out[i]["start"] for i in range(timed_idx[-1] + 1, len(out)) if out[i]]
            lo = max(before) if before else 0.0
            hi = min(after) if after else duration
            f0, f1 = int(lo * 1000 / stride), int(math.ceil(hi * 1000 / stride))
            try:
                local = align_tokens(emissions[f0:f1], stride, [normalize(spec["words"][i]["text"]) for i in timed_idx], tokenizer, f0)
                local_mean = sum(t["score"] for t in local) / len(local)
                if local_mean > mean_score:
                    for i, t in zip(timed_idx, local):
                        out[i] = {"start": snap_to_speech(t["start"], t["end"], regions), "end": t["end"], "score": t["score"]}
                    mean_score = local_mean
            except Exception as err:  # keep the global result
                print(f"::align:: re-align of ayah {surah}:{ayah} failed: {err}", flush=True)
            warnings.append(
                {
                    "surah": surah,
                    "ayah": ayah,
                    "maxGap": round(max(gaps, default=0), 2),
                    "longestWord": round(long_word, 2),
                    "meanScore": round(mean_score, 3),
                    "message": "Possible repetition, long pause or weak match \u2014 check this ayah in the sync preview.",
                }
            )

    # Over-long words at the edges of a passage have swallowed the pause, "Ameen" or takbir next to them.
    by_passage = {}
    for i, w in enumerate(spec["words"]):
        if out[i]:
            by_passage.setdefault(w.get("passage", 0), []).append(i)
    for idxs in by_passage.values():
        shown = [i for i in idxs if not spec["words"][i].get("hidden")]
        if not shown:
            continue
        first, last = idxs[0], shown[-1]
        cap_first = max_word_sec(normalize(spec["words"][first]["text"]))
        if out[first]["end"] - out[first]["start"] > cap_first:
            out[first]["start"] = round(out[first]["end"] - cap_first, 3)
        cap_last = max_word_sec(normalize(spec["words"][last]["text"]))
        if out[last]["end"] - out[last]["start"] > cap_last:
            out[last]["end"] = round(out[last]["start"] + cap_last, 3)

    for i, start in find_first_takes(spec, out, emissions, stride, tokenizer).items():
        out[i]["firstTake"] = start

    # Words with nothing to pronounce (waqf marks etc.) sit at the end of the word before them.
    last = 0.0
    for i, w in enumerate(spec["words"]):
        if out[i] is None:
            out[i] = {"start": last, "end": last, "score": 0.0, "mark": True}
        last = out[i]["end"]

    result = [
        {**w, **{k: (round(v, 3) if isinstance(v, float) else v) for k, v in out[i].items()}}
        for i, w in enumerate(spec["words"])
    ]
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    meta = {
        "model": "MahmoudAshraf/mms-300m-1130-forced-aligner",
        "device": device,
        "duration": duration,
        "prefix": [{"label": k, "start": round(a, 3), "end": round(b, 3)} for k, (a, b) in prefix_times.items()],
        "speech": regions,
        "vadUsed": regions is not None,
        "warnings": warnings,
    }
    with open(re.sub(r"\.json$", ".meta.json", output_path), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print(f"::align:: done: {len(result)} words, {len(warnings)} warning(s)", flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: align.py <align-input.json> <alignment.json>")
    main(sys.argv[1], sys.argv[2])
