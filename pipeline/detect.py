#!/usr/bin/env python3
"""Passage detection, step 1: transcribe the recitation so pipeline/detect.ts can find which
surahs/ayahs it contains.

    python pipeline/detect.py <audio> <transcript.json>

Model: DETECT_MODEL env var, default tarteel-ai/whisper-base-ar-quran (Whisper fine-tuned on Quran
recitation). Any Whisper checkpoint works, e.g. openai/whisper-small. The transcript is only used
to identify the passage; it is never displayed.
"""
import json
import os
import sys

# Apple GPU (MPS): run any operation it lacks on the CPU instead of failing. Must be set before torch loads.
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

DEFAULT_MODEL = "tarteel-ai/whisper-base-ar-quran"


def main(audio_path, output_path):
    import torch
    from ctc_forced_aligner import load_audio
    from transformers import pipeline

    model_id = os.environ.get("DETECT_MODEL", DEFAULT_MODEL)
    device = os.environ.get("DETECT_DEVICE") or (
        "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
    )
    print(f"::detect:: loading speech recognition model {model_id} on {device}", flush=True)
    asr = pipeline("automatic-speech-recognition", model=model_id, device=device)

    waveform = load_audio(audio_path, torch.float32, "cpu").numpy()
    duration = len(waveform) / 16000
    print(f"::detect:: transcribing {duration:.0f}s of audio", flush=True)

    # Whisper hears 30s at a time: cut the audio into 28s windows (2s overlap so no word is lost at a
    # cut) and transcribe them as a batch. Plain arrays, not dicts: the pipeline consumes dict inputs.
    window, hop = 28 * 16000, 26 * 16000
    pieces = [waveform[i:i + window].copy() for i in range(0, max(1, len(waveform) - 16000), hop)]

    def transcribe(**kwargs):
        return asr([p.copy() for p in pieces], batch_size=4, **kwargs)

    try:
        results = transcribe(generate_kwargs={"language": "arabic", "task": "transcribe"})
    except ValueError:
        # Fine-tuned checkpoints without language tokens (e.g. the Tarteel model) are Arabic-only anyway.
        results = transcribe()

    texts = [r["text"].strip() for r in results]
    chunks = [{"start": i * 26.0, "end": min(duration, i * 26.0 + 28.0), "text": t} for i, t in enumerate(texts)]
    text = " ".join(texts)
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump({"model": model_id, "duration": duration, "text": text, "chunks": chunks}, f, ensure_ascii=False, indent=1)
    print(f"::detect:: transcribed {len(text.split())} words", flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: detect.py <audio> <transcript.json>")
    main(sys.argv[1], sys.argv[2])
