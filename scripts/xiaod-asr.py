#!/usr/bin/env python3
"""xiaod-asr: Xiaod voice sidecar (original implementation).

Reads microphone audio (or a wav file with --file), segments it with a
Silero VAD, recognizes each segment with SenseVoice (offline, int8,
ITN enabled) via the sherpa-onnx Python package, and prints one JSON
event per line on stdout:

    {"type": "ready", ...}
    {"type": "speech"}
    {"type": "result", "text": "...", "confidence": 1, "grammar": ""}
    {"type": "error", "error": "..."}

This process only listens and transcribes. Wake-word matching and the
conversation state machine live on the Node side (ConversationCore);
nothing about "xiaod" wake words is decided here.

Exit code is non-zero when the recognizer cannot be built or no audio
source is available, after printing a {"type": "error"} line, so the
host can fall back to the SAPI listener and report the reason.
"""

import argparse
import json
import sys


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def build_recognizer(args):
    import sherpa_onnx

    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=args.sense_voice_model,
        tokens=args.tokens,
        num_threads=args.num_threads,
        use_itn=True,
        language=args.language,
        debug=False,
    )
    return recognizer


def build_vad(args):
    import sherpa_onnx

    config = sherpa_onnx.VadModelConfig()
    config.silero_vad.model = args.vad_model
    config.silero_vad.threshold = args.vad_threshold
    config.silero_vad.min_silence_duration = args.min_silence
    config.silero_vad.min_speech_duration = args.min_speech
    config.silero_vad.max_speech_duration = args.max_segment
    config.sample_rate = args.sample_rate
    return sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=100)


def recognize(recognizer, sample_rate, samples):
    stream = recognizer.create_stream()
    stream.accept_waveform(sample_rate, samples)
    recognizer.decode_stream(stream)
    return stream.result.text.strip()


def drain_segments(vad, recognizer, sample_rate):
    """Recognize every segment the VAD has completed; returns count."""
    count = 0
    while not vad.empty():
        segment = vad.front  # property in the Python bindings, not a method
        vad.pop()
        if len(segment.samples) == 0:
            continue
        text = recognize(recognizer, sample_rate, segment.samples)
        if text:
            emit({"type": "result", "text": text, "confidence": 1, "grammar": ""})
            count += 1
    return count


def run_file(args, recognizer, vad):
    """--file mode: VAD + recognition over a wav file (no microphone)."""
    import wave

    import numpy as np

    with wave.open(args.file, "rb") as wf:
        if wf.getnchannels() != 1 or wf.getsampwidth() != 2:
            raise ValueError("wav must be mono 16-bit PCM")
        sample_rate = wf.getframerate()
        frames = wf.readframes(wf.getnframes())
    samples = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0

    window = 512
    for start in range(0, len(samples), window):
        vad.accept_waveform(samples[start:start + window].tolist())
        drain_segments(vad, recognizer, sample_rate)
    vad.flush()
    drain_segments(vad, recognizer, sample_rate)
    return 0


def run_microphone(args, recognizer, vad):
    """Microphone mode. sounddevice is imported here only, so --file
    mode (and --help) never depends on PortAudio being installed."""
    import queue

    import numpy as np
    import sounddevice as sd

    window = 512
    audio_queue = queue.Queue()

    def callback(indata, frames, time_info, status):
        if status:
            emit({"type": "error", "error": f"audio status: {status}"})
        audio_queue.put(indata.copy())

    was_speech = False
    with sd.InputStream(
        samplerate=args.sample_rate,
        channels=1,
        dtype="float32",
        blocksize=window,
        callback=callback,
    ):
        while True:
            chunk = audio_queue.get()
            flat = np.asarray(chunk, dtype=np.float32).reshape(-1)
            for start in range(0, len(flat), window):
                piece = flat[start:start + window]
                if len(piece) < window:
                    piece = np.pad(piece, (0, window - len(piece)))
                vad.accept_waveform(piece.tolist())
                detected = vad.is_speech_detected()
                if detected and not was_speech:
                    emit({"type": "speech"})
                was_speech = detected
                drain_segments(vad, recognizer, args.sample_rate)


def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="xiaod-asr",
        description="Xiaod sherpa-onnx sidecar: Silero VAD + SenseVoice, JSON lines on stdout.",
    )
    parser.add_argument("--vad-model", required=True, help="path to silero_vad.onnx")
    parser.add_argument("--sense-voice-model", required=True, help="path to SenseVoice model (.onnx, int8)")
    parser.add_argument("--tokens", required=True, help="path to tokens.txt")
    parser.add_argument("--language", default="auto", help="SenseVoice language: auto/zh/en/ja/ko/yue")
    parser.add_argument("--sample-rate", type=int, default=16000)
    parser.add_argument("--num-threads", type=int, default=2)
    parser.add_argument("--vad-threshold", type=float, default=0.5)
    parser.add_argument("--min-silence", type=float, default=0.6, help="seconds of silence that close a segment")
    parser.add_argument("--min-speech", type=float, default=0.25, help="minimum speech seconds per segment")
    parser.add_argument("--max-segment", type=float, default=20.0, help="maximum segment seconds")
    parser.add_argument("--file", default="", help="recognize this wav file instead of the microphone")
    args = parser.parse_args(argv)

    try:
        recognizer = build_recognizer(args)
        vad = build_vad(args)
    except Exception as exc:  # import failure, missing model, bad config
        emit({"type": "error", "error": f"init failed: {exc}"})
        return 2

    emit({
        "type": "ready",
        "recognizer": "sherpa-onnx SenseVoice (python sidecar)",
        "language": args.language,
        "mode": "file" if args.file else "microphone",
    })
    try:
        if args.file:
            return run_file(args, recognizer, vad)
        return run_microphone(args, recognizer, vad)
    except KeyboardInterrupt:
        return 0
    except Exception as exc:  # no microphone, PortAudio missing, bad wav...
        emit({"type": "error", "error": str(exc)})
        return 3


if __name__ == "__main__":
    sys.exit(main())
