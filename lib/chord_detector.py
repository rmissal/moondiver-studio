import sys
import json
import numpy as np
import warnings

warnings.filterwarnings("ignore")

try:
    import librosa
except ImportError:
    print(json.dumps({"status": "error", "message": "Missing dependencies. Run: pip install librosa scipy numpy"}))
    sys.exit(1)

NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def build_triad_templates():
    """Build 24 clean Major & Minor triad templates for Harmony and Bass (with inversion support)."""
    names = []
    harm_t = []
    bass_t = []

    for i in range(12):
        for suffix, intervals in [("", [0, 4, 7]), ("m", [0, 3, 7])]:
            # Mid-range harmonic template
            h = np.zeros(12, dtype=np.float64)
            h[(i + intervals[0]) % 12] = 1.25  # Root
            h[(i + intervals[1]) % 12] = 1.00  # 3rd
            h[(i + intervals[2]) % 12] = 0.95  # 5th
            harm_t.append(h / np.linalg.norm(h))

            # Bass template: strong root, solid credit for 1st inversion (e.g. C/E, G/B walking bass)
            b = np.zeros(12, dtype=np.float64)
            b[(i + intervals[0]) % 12] = 1.00  # Root in bass
            b[(i + intervals[1]) % 12] = 0.42  # 3rd in bass (slash chord 1st inversion, e.g. C/E -> C)
            b[(i + intervals[2]) % 12] = 0.25  # 5th in bass (2nd inversion)
            bass_t.append(b / np.linalg.norm(b))

            names.append(NOTES[i] + suffix)

    return np.array(harm_t), np.array(bass_t), names


def fold_octaves_to_chroma(cqt_mag):
    """Fold a sharp semitone CQT matrix (N_semitones x T) into 12 pitch classes."""
    chroma = np.zeros((12, cqt_mag.shape[1]), dtype=np.float64)
    for b in range(cqt_mag.shape[0]):
        chroma[b % 12] += cqt_mag[b]
    return chroma


def viterbi_decode(scores, self_stay_bonus=0.22):
    """
    Decode optimal chord path across beat frames using Viterbi dynamic programming.
    `scores` shape: (N_chords, T_beats) in [0, 1].
    `self_stay_bonus` penalizes rapid 1-beat chord flickering while cleanly allowing real 2-beat changes.
    """
    n_states, n_frames = scores.shape
    if n_frames == 0:
        return np.array([], dtype=int)

    dp = np.zeros((n_states, n_frames), dtype=np.float64)
    backptr = np.zeros((n_states, n_frames), dtype=int)
    dp[:, 0] = scores[:, 0]

    for t in range(1, n_frames):
        prev = dp[:, t - 1]
        best_prev_idx = int(np.argmax(prev))
        best_prev_val = prev[best_prev_idx]

        # Compare staying on state s vs switching from the globally best previous state
        stay_scores = prev + self_stay_bonus
        switch_scores = np.full(n_states, best_prev_val, dtype=np.float64)

        stay_wins = stay_scores >= switch_scores
        dp[:, t] = np.where(stay_wins, stay_scores, switch_scores) + scores[:, t]
        backptr[:, t] = np.where(stay_wins, np.arange(n_states), best_prev_idx)

    path = np.zeros(n_frames, dtype=int)
    path[-1] = int(np.argmax(dp[:, -1]))
    for t in range(n_frames - 2, -1, -1):
        path[t] = backptr[path[t + 1], t + 1]
    return path


def detect_extension_for_triad(root_idx, is_minor, harm_vec):
    """
    Secondary pass: given an already-locked triad (root + major/minor), check if a prominent
    guitar-friendly extension (m7, maj7, 7, add9, sus4) is genuinely present in the mid harmony.
    """
    h = harm_vec / (np.max(harm_vec) + 1e-9)
    root = NOTES[root_idx]
    third_energy = h[(root_idx + (3 if is_minor else 4)) % 12]
    fourth_energy = h[(root_idx + 5) % 12]
    second_energy = h[(root_idx + 2) % 12]
    min7_energy = h[(root_idx + 10) % 12]
    maj7_energy = h[(root_idx + 11) % 12]

    if is_minor:
        if min7_energy > 0.52 and min7_energy >= third_energy * 0.65:
            return root + "m7"
        return root + "m"
    else:
        # Major triad extensions
        if fourth_energy > 0.68 and fourth_energy > third_energy * 1.15:
            return root + "sus4"
        if maj7_energy > 0.55 and maj7_energy > min7_energy * 1.25:
            return root + "maj7"
        if min7_energy > 0.55 and min7_energy > maj7_energy * 1.25:
            return root + "7"
        if second_energy > 0.58 and second_energy >= third_energy * 0.70:
            return root + "add9"
        return root


def calculate_optimal_capo(segments):
    """Find the most playable guitar capo in frets 0..7 maximizing open campfire chord coverage."""
    easy_shapes = {"C", "G", "D", "A", "E", "Am", "Em", "Dm"}
    common_shapes = {"F", "Bm"}
    best_capo = 0
    best_score = -1e9
    total_dur = sum(max(0.1, s["end"] - s["start"]) for s in segments) or 1.0

    for capo in range(8):  # Playable guitar neck range: frets 0..7
        score = 0.0
        for seg in segments:
            chord = seg["chord"]
            root = chord[:2] if len(chord) > 1 and chord[1] == "#" else chord[0]
            suffix = chord[len(root):]
            if root not in NOTES:
                continue
            trans_root = NOTES[(NOTES.index(root) - capo) % 12]
            is_minor = suffix.startswith("m") and not suffix.startswith("maj")
            triad = trans_root + ("m" if is_minor else "")
            dur = max(0.1, seg["end"] - seg["start"])
            if triad in easy_shapes:
                score += dur * 1.0
            elif triad in common_shapes:
                score += dur * 0.45

        score -= capo * 0.015 * total_dur
        if score > best_score:
            best_score = score
            best_capo = capo

    return best_capo


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"status": "error", "message": "No input file provided"}))
        return

    filepath = sys.argv[1]

    try:
        # Load audio (22.05 kHz is ideal for CQT up to ~11 kHz)
        y, sr = librosa.load(filepath, sr=22050, mono=True)
        duration = float(librosa.get_duration(y=y, sr=sr))

        # Harmonic-percussive separation (removes drums/rimshots before pitch analysis)
        y_harmonic, _ = librosa.effects.hpss(y, margin=2.0)

        # Estimate tuning offset (protects against slightly flat/sharp recordings)
        tuning = float(librosa.estimate_tuning(y=y_harmonic, sr=sr))

        # High-resolution 36-bin/octave CQT (3 bins per semitone); center bin eliminates semitone bleed
        C_hr = np.abs(
            librosa.cqt(
                y_harmonic,
                sr=sr,
                fmin=librosa.note_to_hz("C1"),
                n_bins=72 * 3,
                bins_per_octave=36,
                tuning=tuning,
            )
        )
        C_sharp = C_hr[0::3, :]  # 72 sharp semitone bins (C1..B6)

        # Separate Bass (C1..B2 = 32..247 Hz) and Mid Harmony (C3..B5 = 130..987 Hz)
        bass_chroma = fold_octaves_to_chroma(C_sharp[0:24, :])
        harm_chroma = fold_octaves_to_chroma(C_sharp[24:60, :])

        # Beat tracking for musical grid alignment
        tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
        bpm = float(tempo[0]) if isinstance(tempo, np.ndarray) else float(tempo)
        if bpm <= 0:
            bpm = 120.0

        # Sync Bass & Harmony chroma to beat intervals (median suppresses vocal passing notes)
        if len(beat_frames) < 2:
            hop = int(sr * 0.5 / 512)
            beat_frames = np.arange(0, C_sharp.shape[1], max(1, hop))

        bass_sync = librosa.util.sync(bass_chroma, beat_frames, aggregate=np.median)
        harm_sync = librosa.util.sync(harm_chroma, beat_frames, aggregate=np.median)

        bass_norm = librosa.util.normalize(bass_sync, norm=2, axis=0)
        harm_norm = librosa.util.normalize(harm_sync, norm=2, axis=0)

        # Pass 1: Score against 24 clean Major/Minor triads (66% Mid Harmony + 34% Bass Root)
        H_T, B_T, triad_names = build_triad_templates()
        triad_scores = 0.66 * np.dot(H_T, harm_norm) + 0.34 * np.dot(B_T, bass_norm)

        # Viterbi HMM smoothing scaled gently to tempo (prevents 1-beat flutter, preserves half-bar changes)
        beat_dur = 60.0 / bpm
        stay_bonus = 0.28 if beat_dur < 0.45 else 0.20
        best_triads = viterbi_decode(triad_scores, self_stay_bonus=stay_bonus)

        # Build time boundaries aligned to beats
        beat_times = librosa.frames_to_time(beat_frames, sr=sr)
        boundaries = [0.0] + [float(t) for t in beat_times] + [duration]
        # Ensure boundaries length matches best_triads + 1
        n_intervals = min(len(best_triads), len(boundaries) - 1)

        # Group contiguous beats with the same locked triad
        raw_segments = []
        cur_idx = int(best_triads[0])
        seg_start_beat = 0

        for b in range(1, n_intervals):
            idx = int(best_triads[b])
            if idx != cur_idx:
                raw_segments.append((cur_idx, seg_start_beat, b))
                cur_idx = idx
                seg_start_beat = b
        raw_segments.append((cur_idx, seg_start_beat, n_intervals))

        # Absorb ultra-short passing glitches (< 0.85s) into neighbor while preserving 2-beat half-bar chords (~1.4s+)
        min_dur = min(0.85, beat_dur * 2.2)
        clean_groups = []
        for triad_idx, b0, b1 in raw_segments:
            seg_dur = boundaries[b1] - boundaries[b0]
            if seg_dur < min_dur and len(clean_groups) > 0:
                prev_idx, prev_b0, _ = clean_groups[-1]
                clean_groups[-1] = (prev_idx, prev_b0, b1)
            elif len(clean_groups) > 0 and clean_groups[-1][0] == triad_idx:
                prev_idx, prev_b0, _ = clean_groups[-1]
                clean_groups[-1] = (prev_idx, prev_b0, b1)
            else:
                clean_groups.append((triad_idx, b0, b1))

        # Pass 2: Optionally enrich each locked triad with genuine chord color (m7, maj7, 7, add9, sus4)
        final_segments = []
        for triad_idx, b0, b1 in clean_groups:
            triad_name = triad_names[triad_idx]
            root = triad_name[:2] if len(triad_name) > 1 and triad_name[1] == "#" else triad_name[0]
            is_minor = triad_name.endswith("m")
            root_idx = NOTES.index(root)

            # Median mid-range chroma over the whole locked chord segment
            seg_harm = np.median(harm_sync[:, b0:b1], axis=1)
            enriched_chord = detect_extension_for_triad(root_idx, is_minor, seg_harm)

            start_t = float(boundaries[b0])
            end_t = float(boundaries[b1])
            seg_dur = end_t - start_t

            if len(final_segments) > 0 and final_segments[-1]["chord"] == enriched_chord:
                final_segments[-1]["end"] = round(end_t, 2)
                final_segments[-1]["beats"] = int(round((end_t - final_segments[-1]["start"]) / beat_dur))
            else:
                final_segments.append(
                    {
                        "start": round(start_t, 2),
                        "end": round(end_t, 2),
                        "chord": enriched_chord,
                        "beats": max(1, int(round(seg_dur / beat_dur))),
                    }
                )

        best_capo = calculate_optimal_capo(final_segments)

        print(
            json.dumps(
                {
                    "status": "success",
                    "chords": final_segments,
                    "bpm": round(bpm),
                    "capo": best_capo,
                }
            )
        )
    except Exception as e:
        print(json.dumps({"status": "error", "message": str(e)}))


if __name__ == "__main__":
    main()
