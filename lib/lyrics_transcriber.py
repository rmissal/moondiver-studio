import sys
import os
import json
import time
import argparse
import warnings

warnings.filterwarnings("ignore")


def register_torch_cuda_dlls():
    """Add PyTorch bundled cuDNN / cuBLAS DLL directories on Windows so CTranslate2 can use CUDA."""
    if os.name != "nt":
        return
    try:
        import torch  # noqa: F401
        torch_dir = os.path.dirname(torch.__file__)
        site_packages = os.path.dirname(torch_dir)
        candidate_dirs = [
            os.path.join(torch_dir, "lib"),
            os.path.join(site_packages, "nvidia", "cudnn", "bin"),
            os.path.join(site_packages, "nvidia", "cublas", "bin"),
            os.path.join(site_packages, "nvidia", "cuda_runtime", "bin"),
        ]
        for d in candidate_dirs:
            if os.path.isdir(d):
                try:
                    os.add_dll_directory(d)
                except Exception:
                    pass
                if d not in os.environ.get("PATH", ""):
                    os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
    except Exception:
        pass


def find_vocal_stem(audio_file):
    """Look for a Demucs-separated vocals.wav for cleaner lyrics transcription."""
    abs_path = os.path.abspath(audio_file)
    parent_dir = os.path.dirname(abs_path)
    base_name = os.path.splitext(os.path.basename(abs_path))[0]
    # Strip optional leading track number like "01 - "
    import re
    clean_name = re.sub(r"^\d+[\s_-]*", "", base_name).strip()

    # Candidate album root dirs (e.g. if audio_file is inside mastered_versions_v1/wav/)
    album_roots = [parent_dir]
    if os.path.basename(parent_dir).lower() in ("wav", "mp3"):
        grandparent = os.path.dirname(parent_dir)
        album_roots.append(grandparent)
        album_roots.append(os.path.dirname(grandparent))

    candidate_names = list(dict.fromkeys([base_name, clean_name]))
    for root in album_roots:
        for name in candidate_names:
            for sub in (
                os.path.join(root, "htdemucs_ft", name, "vocals.wav"),
                os.path.join(root, "suno_exports", "htdemucs_ft", name, "vocals.wav"),
            ):
                if os.path.isfile(sub):
                    return sub
    return None


def load_model(model_size):
    register_torch_cuda_dlls()
    import ctranslate2
    from faster_whisper import WhisperModel

    use_cuda = ctranslate2.get_cuda_device_count() > 0
    if use_cuda:
        try:
            return WhisperModel(model_size, device="cuda", compute_type="float16"), "cuda"
        except Exception:
            pass
    return WhisperModel(model_size, device="cpu", compute_type="int8"), "cpu"


def transcribe_lyrics(audio_file, model_size="large-v3-turbo", language=None):
    if not os.path.isfile(audio_file):
        return {"status": "error", "message": f"Audio file not found: {audio_file}"}

    t0 = time.time()
    vocal_stem = find_vocal_stem(audio_file)
    source_file = vocal_stem if vocal_stem else audio_file

    try:
        import numpy as np
        import librosa
        audio_16k, _ = librosa.load(source_file, sr=16000, mono=True)
        audio_16k = np.asarray(audio_16k, dtype=np.float32)
    except Exception as e:
        return {"status": "error", "message": f"Failed to decode audio file: {e}"}

    try:
        model, device_used = load_model(model_size)
    except Exception as e:
        return {"status": "error", "message": f"Failed to load Whisper model: {e}"}

    lang_arg = None if (not language or language.lower() == "auto") else language.lower()

    def run_transcribe(mdl):
        # NOTE: Do NOT enable Silero vad_filter on music mixes — Silero VAD is trained on clean speech
        # and aggressively drops sung vocals whenever drums/guitars enter (truncating 80%+ of rock/indie songs).
        # Instead, rely on Whisper's built-in no_speech/compression/logprob thresholds + hallucination filter.
        hallucination_phrases = {
            "thank you",
            "thank you.",
            "thanks for watching",
            "thanks for watching.",
            "thank you for watching",
            "thank you for watching.",
            "subscribe",
            "subtitles by",
            "amara.org",
            "vielen dank fürs zuschauen",
            "vielen dank fürs zuschauen.",
        }
        segs_gen, info = mdl.transcribe(
            audio_16k,
            language=lang_arg,
            word_timestamps=True,
            vad_filter=False,
            condition_on_previous_text=False,
            no_speech_threshold=0.75,
            compression_ratio_threshold=2.2,
            log_prob_threshold=-1.0,
            beam_size=5,
        )
        segments_out = []
        for seg in segs_gen:
            text = (seg.text or "").strip()
            if not text:
                continue
            low = text.lower()
            no_speech = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
            if no_speech > 0.72 and (low in hallucination_phrases or len(low) <= 4):
                continue
            if any(h in low for h in ("subtitles by", "amara.org", "thanks for watching", "thank you for watching")):
                continue
            words_out = []
            if seg.words:
                for w in seg.words:
                    w_text = (w.word or "").strip()
                    if not w_text:
                        continue
                    words_out.append({
                        "word": w_text,
                        "start": round(float(w.start), 2),
                        "end": round(float(w.end), 2),
                    })
            segments_out.append({
                "start": round(float(seg.start), 2),
                "end": round(float(seg.end), 2),
                "text": text,
                "words": words_out,
            })
        return segments_out, info

    try:
        segments, info = run_transcribe(model)
    except Exception:
        # Runtime cuDNN failure fallback to CPU int8
        if device_used == "cuda":
            from faster_whisper import WhisperModel
            model = WhisperModel(model_size, device="cpu", compute_type="int8")
            device_used = "cpu"
            segments, info = run_transcribe(model)
        else:
            raise

    return {
        "status": "success",
        "sourceFile": source_file,
        "usedVocalStem": bool(vocal_stem),
        "device": device_used,
        "model": model_size,
        "language": info.language,
        "languageProbability": round(float(info.language_probability), 3),
        "duration": round(float(info.duration), 2),
        "segments": segments,
        "processingTimeSec": round(time.time() - t0, 2),
    }


def main():
    parser = argparse.ArgumentParser(description="Transcribe song lyrics with word-level timestamps.")
    parser.add_argument("audio_file", help="Path to audio file")
    parser.add_argument(
        "--model",
        default="large-v3-turbo",
        help="Whisper model size (tiny, base, small, medium, large-v3-turbo, large-v3)",
    )
    parser.add_argument("--language", default="auto", help="Language code (e.g. de, en, auto)")
    args = parser.parse_args()

    try:
        result = transcribe_lyrics(args.audio_file, model_size=args.model, language=args.language)
        print(json.dumps(result, ensure_ascii=False))
    except Exception as e:
        print(json.dumps({"status": "error", "message": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
