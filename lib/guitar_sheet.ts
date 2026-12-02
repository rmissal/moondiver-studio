/**
 * Guitar Chord + Lyrics Sheet Engine
 * Aligns beat-synchronous chord progressions with word-level Whisper lyrics
 * and renders print-ready Markdown guitar sheets (Chords-over-Lyrics & ChordPro).
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { resolveAudioFiles } from './analyzer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const NOTES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

const FLAT_TO_SHARP: Record<string, string> = {
  Db: 'C#',
  Eb: 'D#',
  Gb: 'F#',
  Ab: 'G#',
  Bb: 'A#'
};

export const CHORD_SHAPES: Record<string, string> = {
  C: 'x32010',
  Cm: 'x35543',
  C7: 'x32310',
  Cmaj7: 'x32000',
  Cm7: 'x35343',
  Cadd9: 'x32033',
  Csus4: 'x33011',
  'C#': 'x46664',
  'C#m': 'x46654',
  'C#7': 'x46464',
  'C#maj7': 'x46564',
  'C#m7': 'x46454',
  D: 'xx0232',
  Dm: 'xx0231',
  D7: 'xx0212',
  Dmaj7: 'xx0222',
  Dm7: 'xx0211',
  Dadd9: 'xx0230',
  Dsus4: 'xx0233',
  'D#': 'x68886',
  'D#m': 'x68876',
  'D#7': 'x68686',
  'D#m7': 'x68676',
  E: '022100',
  Em: '022000',
  E7: '020100',
  Emaj7: '021100',
  Em7: '022030',
  Eadd9: '024100',
  Esus4: '022200',
  F: '133211',
  Fm: '133111',
  F7: '131211',
  Fmaj7: 'xx3210',
  Fm7: '131111',
  Fadd9: 'xx3213',
  Fsus4: '133311',
  'F#': '244322',
  'F#m': '244222',
  'F#7': '242322',
  'F#maj7': '243322',
  'F#m7': '242222',
  G: '320003',
  Gm: '355333',
  G7: '320001',
  Gmaj7: '320002',
  Gm7: '353333',
  Gadd9: '320203',
  Gsus4: '330013',
  'G#': '466544',
  'G#m': '466444',
  'G#7': '464544',
  'G#m7': '464444',
  A: 'x02220',
  Am: 'x02210',
  A7: 'x02020',
  Amaj7: 'x02120',
  Am7: 'x02010',
  Aadd9: 'x02420',
  Asus4: 'x02230',
  'A#': 'x13331',
  'A#m': 'x13321',
  'A#7': 'x13131',
  'A#maj7': 'x13231',
  'A#m7': 'x13121',
  B: 'x24442',
  Bm: 'x24432',
  B7: 'x21202',
  Bmaj7: 'x24342',
  Bm7: 'x24232',
  Bsus4: 'x24452'
};

const INSTRUMENTAL_GAP_MIN_SECS = 3.5;
const STANZA_BREAK_GAP_SECS = 1.8;
const WORD_PAUSE_SPLIT_SECS = 1.5;
const INTRO_OUTRO_MIN_SECS = 3.0;
const CHORD_LEAD_TOLERANCE_SECS = 0.35;
const MAX_LINE_CHARS = 64;
const MIN_SIMPLE_CHORD_SECS = 0.65;
const RARE_CHROMATIC_MAX_SHARE = 0.06;
const RARE_CHROMATIC_MAX_HIT_SECS = 1.8;
const MAX_PLAYABLE_CAPO = 7;
const PYTHON_CMD = 'python';
const DEFAULT_WHISPER_MODEL = 'large-v3-turbo';
const DEFAULT_ARTIST = 'SinnTaucher';

const OPEN_CAMPFIRE_CHORDS = new Set(['C', 'G', 'D', 'A', 'E', 'Am', 'Em', 'Dm']);
const COMMON_GUITAR_CHORDS = new Set(['F', 'Bm']);
const PLAYABLE_ADVANCED_CHORDS = new Set([
  'Am7',
  'Asus4',
  'A7',
  'Aadd9',
  'Amaj7',
  'Cadd9',
  'Cmaj7',
  'C7',
  'Dm7',
  'Dsus4',
  'Dadd9',
  'Dmaj7',
  'D7',
  'Em7',
  'Esus4',
  'E7',
  'Fmaj7',
  'Gadd9',
  'Gsus4',
  'Gmaj7',
  'G7',
  'Bm7'
]);

const SHARP_TO_GUITAR_FLAT: Record<string, string> = {
  'A#': 'Bb',
  'D#': 'Eb',
  'G#': 'Ab'
};

export interface ChordSegment {
  start: number;
  end: number;
  chord: string;
  beats?: number;
  advancedChord?: string;
}

export interface LyricWord {
  word: string;
  start: number;
  end: number;
}

export interface LyricSegment {
  start: number;
  end: number;
  text: string;
  words?: LyricWord[];
  sectionLabel?: string;
  preserveLine?: boolean;
}

export interface ChordDetectionResult {
  status: string;
  chords: ChordSegment[];
  bpm: number;
  capo?: number;
}

export interface LyricsTranscriptionResult {
  status: string;
  sourceFile?: string;
  usedVocalStem?: boolean;
  device?: string;
  model?: string;
  language?: string;
  languageProbability?: number;
  duration?: number;
  segments: LyricSegment[];
  processingTimeSec?: number;
}

export type GuitarSheetFormat = 'chords_over_lyrics' | 'chordpro';

export interface GuitarSheetBlock {
  type: 'instrumental' | 'lyric_stanza';
  label: string;
  startTime: number;
  lines: string[];
}

export interface AlignOptions {
  capo?: number;
  format?: GuitarSheetFormat;
  maxLineChars?: number;
}

export interface CapoOption {
  capo: number;
  playableKey: string;
  openChordPercent: number;
  score: number;
}

export interface OptimalCapoResult {
  capo: number;
  originalKey: string;
  playableKey: string;
  openChordPercent: number;
  alternatives: CapoOption[];
}

export interface GuitarSheetRenderParams {
  title: string;
  artist?: string;
  bpm?: number;
  capo: number;
  originalCapoRecommendation?: number;
  originalKey?: string;
  playableKey?: string;
  openChordPercent?: number;
  capoAlternatives?: CapoOption[];
  simplifyChords?: boolean;
  language?: string;
  usedVocalStem?: boolean;
  format?: GuitarSheetFormat;
  chords: ChordSegment[];
  lyricSegments: LyricSegment[];
}

export interface GuitarSheetOptions {
  capo?: number;
  format?: GuitarSheetFormat;
  simplifyChords?: boolean;
  customLyrics?: string;
  language?: string;
  whisperModel?: string;
  artist?: string;
  title?: string;
  outputPath?: string;
  forceRefresh?: boolean;
}

function parseChordParts(chord: string): { root: string; suffix: string; rootIdx: number } | null {
  if (!chord) return null;
  let root = chord.substring(0, 1);
  let suffix = chord.substring(1);
  if (chord.length > 1 && (chord[1] === '#' || chord[1] === 'b')) {
    root = chord.substring(0, 2);
    suffix = chord.substring(2);
  }
  const normalizedRoot = FLAT_TO_SHARP[root] || root;
  const rootIdx = NOTES_SHARP.indexOf(normalizedRoot as (typeof NOTES_SHARP)[number]);
  if (rootIdx === -1) return null;
  return { root: normalizedRoot, suffix, rootIdx };
}

export function formatGuitarChordName(chord: string): string {
  const parts = parseChordParts(chord);
  if (!parts) return chord;
  const prettyRoot = SHARP_TO_GUITAR_FLAT[parts.root] || parts.root;
  return prettyRoot + parts.suffix;
}

export function transposeChord(chord: string, capo: number): string {
  if (!chord || !capo || capo % 12 === 0) return chord;
  const parts = parseChordParts(chord);
  if (!parts) return chord;

  const shift = ((capo % 12) + 12) % 12;
  const transposedIdx = (parts.rootIdx - shift + 12) % 12;
  return NOTES_SHARP[transposedIdx] + parts.suffix;
}

export function getChordShape(chord: string): string {
  if (CHORD_SHAPES[chord]) return CHORD_SHAPES[chord];
  const parts = parseChordParts(chord);
  if (!parts) return '—';
  const normalizedFull = parts.root + parts.suffix;
  if (CHORD_SHAPES[normalizedFull]) return CHORD_SHAPES[normalizedFull];
  // Fallback to base major/minor triad shape if extended shape is not listed
  const isMinor = parts.suffix.startsWith('m') && !parts.suffix.startsWith('maj');
  const base = parts.root + (isMinor ? 'm' : '');
  return CHORD_SHAPES[base] || '—';
}

function mergeAdjacentChords(chords: ChordSegment[]): ChordSegment[] {
  const merged: ChordSegment[] = [];
  for (const seg of chords) {
    if (merged.length > 0 && merged[merged.length - 1].chord === seg.chord) {
      merged[merged.length - 1].end = seg.end;
      if (merged[merged.length - 1].beats !== undefined || seg.beats !== undefined) {
        merged[merged.length - 1].beats = (merged[merged.length - 1].beats || 0) + (seg.beats || 0);
      }
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

export function detectSongKey(chords: ChordSegment[]): {
  key: string;
  majorTonicIdx: number;
  isMinor: boolean;
  diatonicChords: Set<string>;
} {
  if (!chords || chords.length === 0) {
    return { key: 'C', majorTonicIdx: 0, isMinor: false, diatonicChords: new Set(['C', 'Dm', 'Em', 'F', 'G', 'Am']) };
  }

  const durationsByTriad = new Map<string, number>();
  for (const seg of chords) {
    const parts = parseChordParts(seg.chord);
    if (!parts) continue;
    const isMinor = parts.suffix.startsWith('m') && !parts.suffix.startsWith('maj');
    const triad = parts.root + (isMinor ? 'm' : '');
    const dur = Math.max(0.1, seg.end - seg.start);
    durationsByTriad.set(triad, (durationsByTriad.get(triad) || 0) + dur);
  }

  let bestTonic = 0;
  let bestScore = -1;
  let bestDiatonic = new Set<string>();

  for (let t = 0; t < 12; t++) {
    const diatonic = new Set<string>([
      NOTES_SHARP[t], // I
      NOTES_SHARP[(t + 2) % 12] + 'm', // ii
      NOTES_SHARP[(t + 4) % 12] + 'm', // iii
      NOTES_SHARP[(t + 5) % 12], // IV
      NOTES_SHARP[(t + 7) % 12], // V
      NOTES_SHARP[(t + 9) % 12] + 'm', // vi
      NOTES_SHARP[(t + 4) % 12] // V/vi (harmonic minor dominant, e.g. E in Am)
    ]);

    let score = 0;
    for (const [triad, dur] of durationsByTriad.entries()) {
      if (diatonic.has(triad)) score += dur;
    }

    if (score > bestScore) {
      bestScore = score;
      bestTonic = t;
      bestDiatonic = diatonic;
    }
  }

  const majorChord = NOTES_SHARP[bestTonic];
  const minorChord = NOTES_SHARP[(bestTonic + 9) % 12] + 'm';
  const majorDur = durationsByTriad.get(majorChord) || 0;
  const minorDur = durationsByTriad.get(minorChord) || 0;
  // Slightly weight first & last chord for tonic disambiguation
  const firstTriad = chords[0]?.chord;
  const lastTriad = chords[chords.length - 1]?.chord;
  const minorBonus = (firstTriad === minorChord ? 4 : 0) + (lastTriad === minorChord ? 4 : 0);
  const majorBonus = (firstTriad === majorChord ? 4 : 0) + (lastTriad === majorChord ? 4 : 0);
  const isMinor = minorDur + minorBonus > majorDur + majorBonus;

  return {
    key: isMinor ? minorChord : majorChord,
    majorTonicIdx: bestTonic,
    isMinor,
    diatonicChords: bestDiatonic
  };
}

export function simplifyChordProgression(chords: ChordSegment[]): ChordSegment[] {
  if (!chords || chords.length === 0) return [];

  // Pass 1: Collapse jazz/sus/add9 extensions to clean major/minor triads
  const simplified: ChordSegment[] = chords.map((seg, idx) => {
    const parts = parseChordParts(seg.chord);
    if (!parts) return { ...seg };

    let isMinor = parts.suffix.startsWith('m') && !parts.suffix.startsWith('maj');
    if (parts.suffix.includes('sus')) {
      const prev = idx > 0 ? parseChordParts(chords[idx - 1].chord) : null;
      const next = idx < chords.length - 1 ? parseChordParts(chords[idx + 1].chord) : null;
      const prevSameMinor =
        prev && prev.root === parts.root && prev.suffix.startsWith('m') && !prev.suffix.startsWith('maj');
      const nextSameMinor =
        next && next.root === parts.root && next.suffix.startsWith('m') && !next.suffix.startsWith('maj');
      isMinor = Boolean(prevSameMinor || nextSameMinor);
    }

    return {
      ...seg,
      chord: parts.root + (isMinor ? 'm' : '')
    };
  });

  // Pass 2: Merge adjacent identical chords
  let merged = mergeAdjacentChords(simplified);

  // Pass 3: Absorb very short passing flicker (< 1.4s) into neighbor
  if (merged.length > 1) {
    const stabilized: ChordSegment[] = [];
    for (let i = 0; i < merged.length; i++) {
      const seg = merged[i];
      const dur = seg.end - seg.start;
      if (dur < MIN_SIMPLE_CHORD_SECS && stabilized.length > 0) {
        stabilized[stabilized.length - 1].end = seg.end;
      } else {
        stabilized.push({ ...seg });
      }
    }
    merged = mergeAdjacentChords(stabilized);
  }

  // Pass 4: Key-aware filter for rare short chromatic glitches (e.g. stray G# or C#m vocal slide)
  if (merged.length > 2) {
    const keyInfo = detectSongKey(merged);
    const totalDur = merged.reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0) || 1;
    const durByChord = new Map<string, number>();
    for (const s of merged) {
      durByChord.set(s.chord, (durByChord.get(s.chord) || 0) + Math.max(0, s.end - s.start));
    }

    const filtered: ChordSegment[] = [];
    for (const seg of merged) {
      const dur = seg.end - seg.start;
      const share = (durByChord.get(seg.chord) || 0) / totalDur;
      const isRareGlitch =
        !keyInfo.diatonicChords.has(seg.chord) && share < RARE_CHROMATIC_MAX_SHARE && dur < RARE_CHROMATIC_MAX_HIT_SECS;

      if (isRareGlitch && filtered.length > 0) {
        filtered[filtered.length - 1].end = seg.end;
      } else {
        filtered.push({ ...seg });
      }
    }
    merged = mergeAdjacentChords(filtered);
  }

  // Pass 5: Attach dominant underlying advanced voicing hint (e.g. Am7, Fmaj7, Cadd9) for optional display in parentheses
  for (const seg of merged) {
    const segParts = parseChordParts(seg.chord);
    if (!segParts) continue;
    const segDur = Math.max(0.1, seg.end - seg.start);
    const advDurs = new Map<string, number>();

    for (const raw of chords) {
      const overlap = Math.min(seg.end, raw.end) - Math.max(seg.start, raw.start);
      if (overlap <= 0) continue;
      const rawParts = parseChordParts(raw.chord);
      if (!rawParts || rawParts.root !== segParts.root) continue;
      const isExtended =
        rawParts.suffix.includes('7') || rawParts.suffix.includes('9') || rawParts.suffix.includes('sus');
      if (!isExtended) continue;
      const normalizedAdv = rawParts.root + rawParts.suffix;
      advDurs.set(normalizedAdv, (advDurs.get(normalizedAdv) || 0) + overlap);
    }

    let bestAdv: string | undefined;
    let bestOverlap = 0;
    for (const [adv, dur] of advDurs.entries()) {
      if (dur > bestOverlap) {
        bestOverlap = dur;
        bestAdv = adv;
      }
    }

    if (bestAdv && bestOverlap >= 0.7 && bestOverlap / segDur >= 0.35) {
      seg.advancedChord = bestAdv;
    }
  }

  return merged;
}

export function formatSegmentChordLabel(seg: ChordSegment, capo: number): string {
  const base = formatGuitarChordName(transposeChord(seg.chord, capo));
  if (seg.advancedChord) {
    const adv = formatGuitarChordName(transposeChord(seg.advancedChord, capo));
    if (adv !== base && PLAYABLE_ADVANCED_CHORDS.has(adv)) {
      return `${base} (${adv})`;
    }
  }
  return base;
}

export function findOptimalGuitarCapo(chords: ChordSegment[], maxCapo = MAX_PLAYABLE_CAPO): OptimalCapoResult {
  const keyInfo = detectSongKey(chords);
  const originalKey = formatGuitarChordName(keyInfo.key);

  if (!chords || chords.length === 0) {
    return {
      capo: 0,
      originalKey,
      playableKey: originalKey,
      openChordPercent: 100,
      alternatives: []
    };
  }

  const totalDuration = chords.reduce((sum, s) => sum + Math.max(0.1, s.end - s.start), 0);
  const options: CapoOption[] = [];

  for (let capo = 0; capo <= maxCapo; capo++) {
    let playabilityPoints = 0;
    let openDuration = 0;

    for (const seg of chords) {
      const dur = Math.max(0.1, seg.end - seg.start);
      const trans = transposeChord(seg.chord, capo);
      const parts = parseChordParts(trans);
      const triad = parts
        ? parts.root + (parts.suffix.startsWith('m') && !parts.suffix.startsWith('maj') ? 'm' : '')
        : trans;

      if (OPEN_CAMPFIRE_CHORDS.has(triad)) {
        playabilityPoints += dur * 1.0;
        openDuration += dur;
      } else if (COMMON_GUITAR_CHORDS.has(triad)) {
        playabilityPoints += dur * 0.45;
        openDuration += dur * 0.5;
      }
    }

    // Slight preference for lower frets when playability is tied
    const fretPenalty = capo * 0.015 * totalDuration;
    const score = playabilityPoints - fretPenalty;
    const openChordPercent = Math.round((openDuration / totalDuration) * 100);
    const playableKey = formatGuitarChordName(transposeChord(keyInfo.key, capo));

    options.push({ capo, playableKey, openChordPercent, score });
  }

  options.sort((a, b) => b.score - a.score);
  const best = options[0];

  return {
    capo: best.capo,
    originalKey,
    playableKey: best.playableKey,
    openChordPercent: best.openChordPercent,
    alternatives: options.slice(1, 3)
  };
}

export function formatTimestamp(secs: number): string {
  const safe = Math.max(0, Math.floor(secs || 0));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${rem < 10 ? '0' : ''}${rem}`;
}

function splitLongLyricSegment(segment: LyricSegment, maxChars: number): LyricSegment[] {
  if (segment.preserveLine) return [segment];
  const words = segment.words && segment.words.length > 0 ? segment.words : null;
  if (!words) {
    if ((segment.text || '').length <= maxChars) return [segment];
    const tokens = segment.text.trim().split(/\s+/);
    const totalDur = Math.max(0.1, segment.end - segment.start);
    const synthWords: LyricWord[] = tokens.map((word, idx) => ({
      word,
      start: segment.start + (idx / tokens.length) * totalDur,
      end: segment.start + ((idx + 1) / tokens.length) * totalDur
    }));
    return splitLongLyricSegment({ ...segment, words: synthWords }, maxChars);
  }

  const chunks: LyricSegment[] = [];
  let currentWords: LyricWord[] = [];
  let currentLen = 0;

  for (const w of words) {
    const token = w.word.trim();
    if (!token) continue;
    const prevWord = currentWords[currentWords.length - 1];
    const hasLongPause = prevWord && w.start - prevWord.end >= WORD_PAUSE_SPLIT_SECS;
    const addedLen = currentWords.length === 0 ? token.length : token.length + 1;
    if (currentWords.length > 0 && (hasLongPause || currentLen + addedLen > maxChars)) {
      chunks.push({
        start: currentWords[0].start,
        end: currentWords[currentWords.length - 1].end,
        text: currentWords.map(cw => cw.word.trim()).join(' '),
        words: currentWords
      });
      currentWords = [{ ...w, word: token }];
      currentLen = token.length;
    } else {
      currentWords.push({ ...w, word: token });
      currentLen += addedLen;
    }
  }

  if (currentWords.length > 0) {
    chunks.push({
      start: currentWords[0].start,
      end: currentWords[currentWords.length - 1].end,
      text: currentWords.map(cw => cw.word.trim()).join(' '),
      words: currentWords
    });
  }

  if (chunks.length > 0 && segment.sectionLabel) {
    chunks[0].sectionLabel = segment.sectionLabel;
  }

  return chunks.length > 0 ? chunks : [segment];
}

function normalizeWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]/gi, '')
    .trim();
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function wordSimilarityScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 2.0;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen <= 2) return 0;
  const dist = levenshteinDistance(a, b);
  const ratio = 1 - dist / maxLen;
  return ratio >= 0.55 ? ratio * 1.6 : 0;
}

/**
 * Align verbatim user/Suno lyrics (optionally containing [Verse] / [Chorus] headers)
 * onto Whisper's detected word-level timestamps using global fuzzy DP alignment.
 */
export function alignCustomLyricsToTimestamps(
  customLyrics: string,
  whisperSegments: LyricSegment[],
  fallbackDuration = 180
): LyricSegment[] {
  const rawLines = customLyrics.split(/\r?\n/);
  interface ParsedCustomLine {
    text: string;
    tokens: string[];
    sectionLabel?: string;
    startsNewStanza: boolean;
  }

  const parsedLines: ParsedCustomLine[] = [];
  let pendingSection: string | undefined;
  let pendingBreak = false;

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      pendingBreak = true;
      continue;
    }
    const secMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      // Strip Suno prompt directives after ':' (e.g. "[Verse 1: Intimate vocal...]" -> "Verse 1")
      const cleanLabel = secMatch[1].split(':')[0].trim();
      if (cleanLabel && !/^end$/i.test(cleanLabel)) {
        pendingSection = cleanLabel;
      }
      pendingBreak = true;
      continue;
    }
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    parsedLines.push({
      text: trimmed,
      tokens,
      sectionLabel: pendingSection,
      startsNewStanza: pendingBreak
    });
    pendingSection = undefined;
    pendingBreak = false;
  }

  if (parsedLines.length === 0) return whisperSegments;

  // Flatten custom words & Whisper words
  const customWords: Array<{ token: string; norm: string; lineIdx: number }> = [];
  parsedLines.forEach((line, lineIdx) => {
    for (const token of line.tokens) {
      customWords.push({ token, norm: normalizeWord(token), lineIdx });
    }
  });

  const whisperWords: Array<{ norm: string; start: number; end: number }> = [];
  for (const seg of whisperSegments || []) {
    if (seg.words && seg.words.length > 0) {
      for (const w of seg.words) {
        const norm = normalizeWord(w.word);
        if (norm) whisperWords.push({ norm, start: w.start, end: w.end });
      }
    } else if (seg.text) {
      const toks = seg.text.trim().split(/\s+/).filter(Boolean);
      const dur = Math.max(0.1, seg.end - seg.start);
      toks.forEach((t, idx) => {
        const norm = normalizeWord(t);
        if (norm) {
          whisperWords.push({
            norm,
            start: seg.start + (idx / toks.length) * dur,
            end: seg.start + ((idx + 1) / toks.length) * dur
          });
        }
      });
    }
  }

  const N = customWords.length;
  const M = whisperWords.length;
  const matchedStart = new Array<number | null>(N).fill(null);
  const matchedEnd = new Array<number | null>(N).fill(null);

  if (M > 0 && N > 0) {
    // Global monotonic fuzzy alignment DP
    const dp = Array.from({ length: N + 1 }, () => new Float32Array(M + 1));
    const bt = Array.from({ length: N + 1 }, () => new Uint8Array(M + 1)); // 1=diag, 2=up, 3=left

    for (let i = 1; i <= N; i++) {
      const cw = customWords[i - 1].norm;
      for (let j = 1; j <= M; j++) {
        const sim = wordSimilarityScore(cw, whisperWords[j - 1].norm);
        const diag = dp[i - 1][j - 1] + sim;
        const up = dp[i - 1][j];
        const left = dp[i][j - 1];
        if (sim > 0 && diag >= up && diag >= left) {
          dp[i][j] = diag;
          bt[i][j] = 1;
        } else if (up >= left) {
          dp[i][j] = up;
          bt[i][j] = 2;
        } else {
          dp[i][j] = left;
          bt[i][j] = 3;
        }
      }
    }

    let i = N;
    let j = M;
    while (i > 0 && j > 0) {
      const dir = bt[i][j];
      if (dir === 1) {
        matchedStart[i - 1] = whisperWords[j - 1].start;
        matchedEnd[i - 1] = whisperWords[j - 1].end;
        i--;
        j--;
      } else if (dir === 2) {
        i--;
      } else {
        j--;
      }
    }
  }

  // Interpolate timestamps for unmatched words smoothly between anchors
  const spanStart = M > 0 ? whisperWords[0].start : 4.0;
  const spanEnd = M > 0 ? whisperWords[M - 1].end : Math.max(10, fallbackDuration - 4.0);

  const anchors: Array<{ idx: number; start: number; end: number }> = [];
  for (let k = 0; k < N; k++) {
    if (matchedStart[k] !== null && matchedEnd[k] !== null) {
      anchors.push({ idx: k, start: matchedStart[k]!, end: matchedEnd[k]! });
    }
  }

  const wordStarts = new Array<number>(N);
  const wordEnds = new Array<number>(N);

  if (anchors.length === 0) {
    const dur = Math.max(1, spanEnd - spanStart);
    for (let k = 0; k < N; k++) {
      wordStarts[k] = spanStart + (k / N) * dur;
      wordEnds[k] = spanStart + ((k + 1) / N) * dur;
    }
  } else {
    // Fill before first anchor
    const first = anchors[0];
    if (first.idx > 0) {
      const leadDur = Math.max(0.4, Math.min(first.start - spanStart, first.idx * 0.45));
      const leadStart = Math.max(0, first.start - leadDur);
      for (let k = 0; k < first.idx; k++) {
        wordStarts[k] = leadStart + (k / first.idx) * leadDur;
        wordEnds[k] = leadStart + ((k + 1) / first.idx) * leadDur;
      }
    }

    // Fill anchors and gaps between anchors
    for (let a = 0; a < anchors.length; a++) {
      const cur = anchors[a];
      wordStarts[cur.idx] = cur.start;
      wordEnds[cur.idx] = cur.end;

      if (a + 1 < anchors.length) {
        const nxt = anchors[a + 1];
        const gapCount = nxt.idx - cur.idx - 1;
        if (gapCount > 0) {
          const t0 = cur.end;
          const t1 = Math.max(t0 + 0.1, nxt.start);
          const gapSpan = t1 - t0;
          const maxNaturalSpan = gapCount * 1.15;

          if (gapSpan > maxNaturalSpan) {
            // Large instrumental gap between anchors: keep trailing words near cur.end and leading words near nxt.start
            // instead of stretching lyrics across a 20-30s instrumental solo!
            const curLineIdx = customWords[cur.idx].lineIdx;
            const nxtLineIdx = customWords[nxt.idx].lineIdx;
            const pace = 0.52;

            // Split gap words into: (a) tail belonging to cur's line/stanza, (b) mid instrumental lines, (c) lead into nxt
            const tailIdxs: number[] = [];
            const midIdxs: number[] = [];
            const leadIdxs: number[] = [];

            for (let g = 1; g <= gapCount; g++) {
              const idx = cur.idx + g;
              const lIdx = customWords[idx].lineIdx;
              const lineObj = parsedLines[lIdx];
              const isInstrumentalCue =
                (lineObj.sectionLabel && /instrumental|solo|break/i.test(lineObj.sectionLabel)) ||
                /^\(.*\)$/.test(lineObj.text.trim());

              if (isInstrumentalCue) {
                midIdxs.push(idx);
              } else if (lIdx === curLineIdx || (midIdxs.length === 0 && lIdx < nxtLineIdx && !lineObj.sectionLabel)) {
                tailIdxs.push(idx);
              } else {
                leadIdxs.push(idx);
              }
            }

            let tailCursor = t0;
            for (const idx of tailIdxs) {
              wordStarts[idx] = tailCursor;
              wordEnds[idx] = Math.min(t1 - 0.5, tailCursor + pace);
              tailCursor = wordEnds[idx];
            }

            const leadDur = Math.min(Math.max(0.4, (t1 - tailCursor) * 0.45), leadIdxs.length * pace);
            const leadStart = Math.max(tailCursor + 0.2, t1 - leadDur);
            leadIdxs.forEach((idx, k) => {
              wordStarts[idx] = leadStart + (k / Math.max(1, leadIdxs.length)) * leadDur;
              wordEnds[idx] = leadStart + ((k + 1) / Math.max(1, leadIdxs.length)) * leadDur;
            });

            if (midIdxs.length > 0) {
              const midStart = tailCursor + 0.5;
              const midEnd = Math.max(midStart + 0.5, leadStart - 0.5);
              midIdxs.forEach((idx, k) => {
                wordStarts[idx] = midStart + (k / midIdxs.length) * (midEnd - midStart);
                wordEnds[idx] = midStart + ((k + 1) / midIdxs.length) * (midEnd - midStart);
              });
            }
          } else {
            for (let g = 1; g <= gapCount; g++) {
              const idx = cur.idx + g;
              wordStarts[idx] = t0 + ((g - 1) / gapCount) * gapSpan;
              wordEnds[idx] = t0 + (g / gapCount) * gapSpan;
            }
          }
        }
      }
    }

    // Fill after last anchor using actual song duration & natural singing pace (handles quiet outros Whisper VAD skipped)
    const last = anchors[anchors.length - 1];
    const tailCount = N - 1 - last.idx;
    if (tailCount > 0) {
      const avgSecPerWord =
        anchors.length >= 2
          ? Math.min(0.85, Math.max(0.35, (last.end - anchors[0].start) / Math.max(1, last.idx - anchors[0].idx)))
          : 0.55;
      const availableAfter = Math.max(2.0, fallbackDuration - last.end - 3.0);
      const tailDur = Math.min(availableAfter, Math.max(tailCount * avgSecPerWord, 1.0));
      for (let g = 1; g <= tailCount; g++) {
        const idx = last.idx + g;
        wordStarts[idx] = last.end + ((g - 1) / tailCount) * tailDur;
        wordEnds[idx] = last.end + (g / tailCount) * tailDur;
      }
    }
  }

  // Group back into LyricSegments per custom line
  const result: LyricSegment[] = [];
  let cursor = 0;
  for (let lineIdx = 0; lineIdx < parsedLines.length; lineIdx++) {
    const line = parsedLines[lineIdx];
    const words: LyricWord[] = [];
    for (let t = 0; t < line.tokens.length; t++) {
      const wIdx = cursor++;
      words.push({
        word: line.tokens[t],
        start: Number(wordStarts[wIdx].toFixed(2)),
        end: Number(wordEnds[wIdx].toFixed(2))
      });
    }
    const label = line.sectionLabel
      ? line.sectionLabel
      : line.startsNewStanza && lineIdx > 0
        ? formatTimestamp(words[0].start)
        : undefined;
    result.push({
      start: words[0].start,
      end: words[words.length - 1].end,
      text: line.text,
      words,
      sectionLabel: label,
      preserveLine: true
    });
  }

  return result;
}

interface WordPosition {
  word: string;
  start: number;
  end: number;
  charStart: number;
  charEnd: number;
}

function buildWordPositions(segment: LyricSegment): { lyricLine: string; positions: WordPosition[] } {
  const words =
    segment.words && segment.words.length > 0
      ? segment.words
      : segment.text
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((word, idx, arr) => {
            const dur = Math.max(0.1, segment.end - segment.start);
            return {
              word,
              start: segment.start + (idx / arr.length) * dur,
              end: segment.start + ((idx + 1) / arr.length) * dur
            };
          });

  const positions: WordPosition[] = [];
  let cursor = 0;
  const parts: string[] = [];

  for (const w of words) {
    const clean = w.word.trim();
    if (!clean) continue;
    if (parts.length > 0) {
      parts.push(' ');
      cursor += 1;
    }
    const charStart = cursor;
    parts.push(clean);
    cursor += clean.length;
    positions.push({
      word: clean,
      start: w.start,
      end: w.end,
      charStart,
      charEnd: cursor
    });
  }

  return { lyricLine: parts.join(''), positions };
}

function findColumnForTime(time: number, positions: WordPosition[], lineLength: number): number {
  if (positions.length === 0) return 0;
  if (time <= positions[0].start) return 0;

  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    if (time >= p.start && time <= p.end) {
      return p.charStart;
    }
    if (time < p.start) {
      // Between previous word and this word: snap to whichever start is closer
      const prev = positions[i - 1];
      if (!prev) return p.charStart;
      return time - prev.end < p.start - time ? prev.charStart : p.charStart;
    }
  }
  return Math.max(0, lineLength - 1);
}

export function formatChordBarLine(chords: ChordSegment[], capo: number): string {
  if (chords.length === 0) return '';
  const cells = chords.map(c => {
    const name = formatSegmentChordLabel(c, capo);
    return ` ${name.padEnd(Math.max(5, name.length + 1), ' ')}`;
  });
  return `|${cells.join('|')}|`;
}

function findActiveChordAt(chords: ChordSegment[], time: number): ChordSegment | null {
  return chords.find(c => time >= c.start && time < c.end) || null;
}

export interface LineWindow {
  start: number;
  end: number;
  prevChordLabel?: string;
}

export function alignLineChordsOverLyrics(
  segment: LyricSegment,
  chords: ChordSegment[],
  capo: number,
  forceOpeningChord: boolean,
  window?: LineWindow
): { chordLine: string; lyricLine: string; lastLabel?: string } {
  const { lyricLine, positions } = buildWordPositions(segment);
  const events: Array<{ col: number; label: string }> = [];

  const winStart = window ? window.start : segment.start - CHORD_LEAD_TOLERANCE_SECS;
  const winEnd = window ? window.end : segment.end;

  const openingChord = findActiveChordAt(chords, segment.start + 0.15) || findActiveChordAt(chords, segment.start);
  const lineChords = chords.filter(c => c.start >= winStart && c.start < winEnd);

  if (forceOpeningChord && openingChord) {
    const firstIsNearStart = lineChords.length > 0 && Math.abs(lineChords[0].start - segment.start) <= 0.85;
    const openLabel = formatSegmentChordLabel(openingChord, capo);
    if (!firstIsNearStart && openLabel !== window?.prevChordLabel) {
      events.push({ col: 0, label: openLabel });
    }
  }

  for (const c of lineChords) {
    const isTurnaroundAfterLine = c.start > segment.end + 0.15;
    const col = isTurnaroundAfterLine ? lyricLine.length + 1 : findColumnForTime(c.start, positions, lyricLine.length);
    const label = formatSegmentChordLabel(c, capo);
    // Avoid immediate duplicate at same position or repeating previous line's ending chord at col 0
    if (events.length === 0 && col === 0 && label === window?.prevChordLabel) {
      continue;
    }
    if (events.length > 0 && events[events.length - 1].label === label && col <= events[events.length - 1].col + 2) {
      continue;
    }
    events.push({ col, label });
  }

  if (events.length === 0) {
    return { chordLine: '', lyricLine, lastLabel: window?.prevChordLabel };
  }

  let chordLine = '';
  for (const ev of events) {
    const targetCol = chordLine.length === 0 ? ev.col : Math.max(ev.col, chordLine.length + 1);
    if (targetCol > chordLine.length) {
      chordLine += ' '.repeat(targetCol - chordLine.length);
    }
    chordLine += ev.label;
  }

  return { chordLine: chordLine.trimEnd(), lyricLine, lastLabel: events[events.length - 1].label };
}

export function alignLineChordPro(
  segment: LyricSegment,
  chords: ChordSegment[],
  capo: number,
  forceOpeningChord: boolean,
  window?: LineWindow
): string {
  const { lyricLine, positions } = buildWordPositions(segment);
  const insertions: Array<{ col: number; label: string }> = [];

  const winStart = window ? window.start : segment.start - CHORD_LEAD_TOLERANCE_SECS;
  const winEnd = window ? window.end : segment.end;

  const openingChord = findActiveChordAt(chords, segment.start + 0.15) || findActiveChordAt(chords, segment.start);
  const lineChords = chords.filter(c => c.start >= winStart && c.start < winEnd);

  if (forceOpeningChord && openingChord) {
    const firstIsNearStart = lineChords.length > 0 && Math.abs(lineChords[0].start - segment.start) <= 0.85;
    const openLabel = formatSegmentChordLabel(openingChord, capo);
    if (!firstIsNearStart && openLabel !== window?.prevChordLabel) {
      insertions.push({ col: 0, label: openLabel });
    }
  }

  for (const c of lineChords) {
    const isTurnaroundAfterLine = c.start > segment.end + 0.15;
    const col = isTurnaroundAfterLine ? lyricLine.length : findColumnForTime(c.start, positions, lyricLine.length);
    const label = formatSegmentChordLabel(c, capo);
    if (insertions.length === 0 && col === 0 && label === window?.prevChordLabel) {
      continue;
    }
    if (
      insertions.length > 0 &&
      insertions[insertions.length - 1].label === label &&
      col <= insertions[insertions.length - 1].col
    ) {
      continue;
    }
    insertions.push({ col, label });
  }

  if (insertions.length === 0) return lyricLine;

  // Insert from right to left so character offsets stay valid
  let result = lyricLine;
  const sorted = [...insertions].sort((a, b) => b.col - a.col);
  for (const ins of sorted) {
    const safeCol = Math.min(ins.col, result.length);
    result = `${result.slice(0, safeCol)}[${ins.label}]${result.slice(safeCol)}`;
  }
  return result;
}

export function alignChordsAndLyrics(
  chords: ChordSegment[],
  lyricSegments: LyricSegment[],
  options: AlignOptions = {}
): GuitarSheetBlock[] {
  const capo = options.capo ?? 0;
  const format: GuitarSheetFormat = options.format || 'chords_over_lyrics';
  const maxLineChars = options.maxLineChars || MAX_LINE_CHARS;

  const blocks: GuitarSheetBlock[] = [];

  // Pure instrumental track (no lyrics detected)
  if (!lyricSegments || lyricSegments.length === 0) {
    if (chords.length > 0) {
      const lines: string[] = [];
      for (let i = 0; i < chords.length; i += 4) {
        lines.push(formatChordBarLine(chords.slice(i, i + 4), capo));
      }
      blocks.push({
        type: 'instrumental',
        label: 'Instrumental',
        startTime: chords[0].start,
        lines
      });
    }
    return blocks;
  }

  // Split long Whisper segments cleanly at word boundaries
  const wrappedSegments: LyricSegment[] = [];
  for (const seg of lyricSegments) {
    if (!seg.text || !seg.text.trim()) continue;
    wrappedSegments.push(...splitLongLyricSegment(seg, maxLineChars));
  }

  if (wrappedSegments.length === 0) {
    return alignChordsAndLyrics(chords, [], options);
  }

  // 1. Intro instrumental section before first vocal line
  const firstStart = wrappedSegments[0].start;
  if (firstStart >= INTRO_OUTRO_MIN_SECS) {
    const introChords = chords.filter(c => c.start < firstStart - CHORD_LEAD_TOLERANCE_SECS);
    if (introChords.length > 0) {
      const lines: string[] = [];
      for (let i = 0; i < introChords.length; i += 4) {
        lines.push(formatChordBarLine(introChords.slice(i, i + 4), capo));
      }
      blocks.push({
        type: 'instrumental',
        label: 'Intro',
        startTime: introChords[0].start,
        lines
      });
    }
  }

  // Precompute exclusive non-overlapping chord ownership windows across lyric lines
  const winStarts = wrappedSegments.map((seg, i) => {
    if (i === 0) return seg.start - CHORD_LEAD_TOLERANCE_SECS;
    const prevEnd = wrappedSegments[i - 1].end;
    const gap = seg.start - prevEnd;
    if (!seg.preserveLine && gap >= INSTRUMENTAL_GAP_MIN_SECS) {
      return seg.start - CHORD_LEAD_TOLERANCE_SECS;
    }
    return Math.max(prevEnd, seg.start - 0.45);
  });
  const winEnds = wrappedSegments.map((seg, i) => {
    if (i + 1 < wrappedSegments.length) {
      return Math.min(seg.end + 3.0, Math.max(seg.end, winStarts[i + 1]));
    }
    return seg.end + 2.5;
  });

  // 2. Group lyric lines into stanzas & insert Instrumental breaks on long gaps
  let currentStanza: GuitarSheetBlock | null = null;
  let lastEnd = 0;
  let lastPrintedChordLabel: string | undefined;

  for (let i = 0; i < wrappedSegments.length; i++) {
    const seg = wrappedSegments[i];
    const gap = i === 0 ? 0 : seg.start - lastEnd;

    if (!seg.preserveLine && i > 0 && gap >= INSTRUMENTAL_GAP_MIN_SECS) {
      if (currentStanza) {
        blocks.push(currentStanza);
        currentStanza = null;
      }
      const gapChords = chords.filter(
        c => c.start >= lastEnd + 0.25 && c.start < seg.start - CHORD_LEAD_TOLERANCE_SECS
      );
      if (gapChords.length > 0) {
        const instLines: string[] = [];
        for (let k = 0; k < gapChords.length; k += 4) {
          instLines.push(formatChordBarLine(gapChords.slice(k, k + 4), capo));
        }
        blocks.push({
          type: 'instrumental',
          label: `Instrumental (${formatTimestamp(lastEnd)})`,
          startTime: gapChords[0].start,
          lines: instLines
        });
        lastPrintedChordLabel = undefined;
      }
    } else if (!seg.preserveLine && i > 0 && gap >= STANZA_BREAK_GAP_SECS && currentStanza) {
      blocks.push(currentStanza);
      currentStanza = null;
    }

    if (seg.sectionLabel && currentStanza) {
      blocks.push(currentStanza);
      currentStanza = null;
    }

    const isStanzaStart = currentStanza === null;
    if (!currentStanza) {
      currentStanza = {
        type: 'lyric_stanza',
        label: seg.sectionLabel || formatTimestamp(seg.start),
        startTime: seg.start,
        lines: []
      };
    }

    const lineWindow: LineWindow = {
      start: winStarts[i],
      end: winEnds[i],
      prevChordLabel: isStanzaStart ? undefined : lastPrintedChordLabel
    };

    if (format === 'chordpro') {
      currentStanza.lines.push(alignLineChordPro(seg, chords, capo, isStanzaStart, lineWindow));
    } else {
      const { chordLine, lyricLine, lastLabel } = alignLineChordsOverLyrics(
        seg,
        chords,
        capo,
        isStanzaStart,
        lineWindow
      );
      if (chordLine) currentStanza.lines.push(chordLine);
      currentStanza.lines.push(lyricLine);
      lastPrintedChordLabel = lastLabel;
    }

    lastEnd = seg.end;
  }

  if (currentStanza) {
    blocks.push(currentStanza);
  }

  // 3. Outro instrumental section after last vocal line
  const lastChordEnd = chords.length > 0 ? chords[chords.length - 1].end : 0;
  if (lastChordEnd - lastEnd >= INTRO_OUTRO_MIN_SECS) {
    const outroChords = chords.filter(c => c.start >= lastEnd + 0.25);
    if (outroChords.length > 0) {
      const lines: string[] = [];
      for (let i = 0; i < outroChords.length; i += 4) {
        lines.push(formatChordBarLine(outroChords.slice(i, i + 4), capo));
      }
      blocks.push({
        type: 'instrumental',
        label: `Outro (${formatTimestamp(outroChords[0].start)})`,
        startTime: outroChords[0].start,
        lines
      });
    }
  }

  return blocks;
}

export function renderGuitarSheetMarkdown(params: GuitarSheetRenderParams): string {
  const {
    title,
    artist = DEFAULT_ARTIST,
    bpm,
    capo,
    originalCapoRecommendation,
    originalKey,
    playableKey,
    openChordPercent,
    capoAlternatives,
    simplifyChords,
    language,
    usedVocalStem,
    format = 'chords_over_lyrics',
    chords,
    lyricSegments
  } = params;

  const activeChords = chords;

  // Collect unique transposed guitar-friendly chords + optional playable advanced voicings
  const uniqueChords: string[] = [];
  const optionalVoicingsByBase = new Map<string, string[]>();
  for (const c of activeChords) {
    const base = formatGuitarChordName(transposeChord(c.chord, capo));
    if (!uniqueChords.includes(base)) {
      uniqueChords.push(base);
    }
    if (c.advancedChord) {
      const adv = formatGuitarChordName(transposeChord(c.advancedChord, capo));
      if (adv !== base && PLAYABLE_ADVANCED_CHORDS.has(adv)) {
        const list = optionalVoicingsByBase.get(base) || [];
        if (!list.includes(adv)) {
          list.push(adv);
          optionalVoicingsByBase.set(base, list);
        }
      }
    }
  }

  const capoText = capo > 0 ? `Fret ${capo}` : 'None (Open)';
  const capoNote =
    originalCapoRecommendation !== undefined && originalCapoRecommendation !== capo
      ? ` *(recommended: Fret ${originalCapoRecommendation})*`
      : '';

  const metaParts: string[] = [`**Artist:** ${artist}`];
  if (bpm) metaParts.push(`**BPM:** ${Math.round(bpm)}`);
  if (originalKey && playableKey) {
    const keyDisplay =
      capo > 0 && originalKey !== playableKey ? `${originalKey} → Play in **${playableKey}**` : `**${originalKey}**`;
    metaParts.push(`**Key:** ${keyDisplay}`);
  }
  metaParts.push(`**Capo:** ${capoText}${capoNote}`);
  if (openChordPercent !== undefined) metaParts.push(`**Playability:** ${openChordPercent}% Open Chords`);
  if (language) metaParts.push(`**Language:** ${language.toUpperCase()}`);
  if (usedVocalStem) metaParts.push(`**Source:** Isolated Vocal Stem`);

  const lines: string[] = [];
  lines.push(`# 🎸 ${title}`);
  lines.push('');
  lines.push(metaParts.join(' | '));
  if (capoAlternatives && capoAlternatives.length > 0) {
    const altText = capoAlternatives
      .map(a => `Capo ${a.capo} (${a.playableKey}, ${a.openChordPercent}% open)`)
      .join(' · ');
    lines.push('');
    lines.push(`> **Alternative Capo Options:** ${altText}`);
  }
  lines.push('');

  if (uniqueChords.length > 0) {
    const modeLabel = simplifyChords ? 'Easy Guitar Shapes' : 'Full Chords';
    lines.push(`## Chord Reference (${capo > 0 ? `Capo ${capo}` : 'Standard Tuning'} — ${modeLabel})`);
    lines.push('');
    const cols = Math.min(4, uniqueChords.length);
    const headerCells = Array.from({ length: cols }, () => 'Chord / EADGBE');
    const alignCells = Array.from({ length: cols }, () => ':---:');
    lines.push(`| ${headerCells.join(' | ')} |`);
    lines.push(`|${alignCells.join('|')}|`);
    for (let i = 0; i < uniqueChords.length; i += cols) {
      const rowCells: string[] = [];
      for (let c = 0; c < cols; c++) {
        const ch = uniqueChords[i + c];
        if (!ch) {
          rowCells.push('');
        } else {
          const opts = optionalVoicingsByBase.get(ch);
          if (opts && opts.length > 0) {
            const optStr = opts.map(o => `${o} \`${getChordShape(o)}\``).join(', ');
            rowCells.push(`**${ch}** \`${getChordShape(ch)}\` *(${optStr})*`);
          } else {
            rowCells.push(`**${ch}** \`${getChordShape(ch)}\``);
          }
        }
      }
      lines.push(`| ${rowCells.join(' | ')} |`);
    }
    lines.push('');
  }

  const blocks = alignChordsAndLyrics(activeChords, lyricSegments, { capo, format });

  lines.push('## Chords & Lyrics');
  lines.push('');
  lines.push(format === 'chordpro' ? '```chordpro' : '```text');

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (i > 0) lines.push('');
    lines.push(`[${b.label}]`);
    for (const l of b.lines) {
      lines.push(l);
    }
  }

  lines.push('```');
  lines.push('');
  lines.push('---');
  lines.push('*Generated by Moondiver Studio — Auto Chord & Lyrics Guitar Sheet*');
  lines.push('');

  return lines.join('\n');
}

function runPythonJsonScript(scriptPath: string, args: string[]): Promise<any> {
  return new Promise((resolve, reject) => {
    const proc = spawn(PYTHON_CMD, [scriptPath, ...args], { windowsHide: true });
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', d => {
      stdout += d.toString();
    });
    proc.stderr.on('data', d => {
      stderr += d.toString();
    });

    proc.on('error', err => reject(err));
    proc.on('close', () => {
      const successMatch = stdout.match(/\{"status":\s*"success"[\s\S]*\}\s*$/);
      if (successMatch) {
        try {
          resolve(JSON.parse(successMatch[0]));
          return;
        } catch (err: any) {
          reject(new Error(`Failed to parse JSON from ${path.basename(scriptPath)}: ${err.message}`));
          return;
        }
      }
      const errorMatch = stdout.match(/\{"status":\s*"error"[\s\S]*\}\s*$/);
      if (errorMatch) {
        try {
          const parsedErr = JSON.parse(errorMatch[0]);
          reject(new Error(parsedErr.message || 'Python script error'));
          return;
        } catch {}
      }
      reject(
        new Error(
          `Script ${path.basename(scriptPath)} failed.\nSTDOUT: ${stdout.slice(-500)}\nSTDERR: ${stderr.slice(-500)}`
        )
      );
    });
  });
}

function resolveDefaultMarkdownPath(audioFile: string, cleanTitle: string): string {
  const absDir = path.dirname(path.resolve(audioFile));
  const folderName = path.basename(absDir).toLowerCase();

  if (folderName === 'wav' || folderName === 'mp3') {
    const versionDir = path.dirname(absDir);
    const albumDir = path.dirname(versionDir);
    return path.join(albumDir, 'guitar_sheets', `${cleanTitle}.md`);
  }
  if (folderName === 'suno_exports') {
    const albumDir = path.dirname(absDir);
    return path.join(albumDir, 'guitar_sheets', `${cleanTitle}.md`);
  }
  return path.join(absDir, `${cleanTitle}.guitar.md`);
}

export async function generateGuitarSheetForFile(targetFile: string, options: GuitarSheetOptions = {}) {
  const resolvedFile = path.resolve(targetFile);
  if (!fs.existsSync(resolvedFile)) {
    throw new Error(`Audio file not found: ${resolvedFile}`);
  }

  const baseNoExt = resolvedFile.replace(/\.[^/.]+$/, '');
  const chordsCachePath = `${baseNoExt}.chords.json`;
  const lyricsCachePath = `${baseNoExt}.lyrics.json`;

  // 1. Load or detect chords
  let chordsData: ChordDetectionResult | null = null;
  if (!options.forceRefresh && fs.existsSync(chordsCachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(chordsCachePath, 'utf8'));
      if (parsed && Array.isArray(parsed.chords)) {
        chordsData = parsed;
      }
    } catch {}
  }
  if (!chordsData) {
    const chordScript = path.join(__dirname, 'chord_detector.py');
    chordsData = await runPythonJsonScript(chordScript, [resolvedFile]);
    fs.writeFileSync(chordsCachePath, JSON.stringify(chordsData, null, 2), 'utf8');
  }

  // 2. Load or transcribe word-level lyrics
  const requestedModel = options.whisperModel || DEFAULT_WHISPER_MODEL;
  let lyricsData: LyricsTranscriptionResult | null = null;
  if (!options.forceRefresh && fs.existsSync(lyricsCachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(lyricsCachePath, 'utf8'));
      const modelMatches = !options.whisperModel
        ? parsed.model === requestedModel || parsed.model === 'large-v3'
        : parsed.model === requestedModel;
      if (parsed && Array.isArray(parsed.segments) && modelMatches) {
        lyricsData = parsed;
      }
    } catch {}
  }
  if (!lyricsData) {
    const lyricsScript = path.join(__dirname, 'lyrics_transcriber.py');
    const lyricsArgs = [resolvedFile, '--model', requestedModel, '--language', options.language || 'auto'];
    lyricsData = await runPythonJsonScript(lyricsScript, lyricsArgs);
    fs.writeFileSync(lyricsCachePath, JSON.stringify(lyricsData, null, 2), 'utf8');
  }

  // Optional: snap user-supplied original Suno lyrics onto Whisper's word timestamps
  const finalLyricSegments =
    options.customLyrics && options.customLyrics.trim().length > 0
      ? alignCustomLyricsToTimestamps(options.customLyrics, lyricsData.segments, lyricsData.duration)
      : lyricsData.segments;

  // 3. Simplify chords (default: true for easy campfire playability) & compute optimal Capo (0-7)
  const rawName = path.basename(resolvedFile, path.extname(resolvedFile));
  const cleanTitle = options.title || rawName.replace(/^\d+[\s_-]*/, '').trim() || rawName;
  const simplifyChords = options.simplifyChords !== false;
  const effectiveChords = simplifyChords ? simplifyChordProgression(chordsData.chords) : chordsData.chords;

  const optimalCapo = findOptimalGuitarCapo(effectiveChords);
  const recommendedCapo = optimalCapo.capo;
  const effectiveCapo = options.capo !== undefined ? Number(options.capo) : recommendedCapo;
  const effectivePlayableKey = formatGuitarChordName(transposeChord(optimalCapo.originalKey, effectiveCapo));

  // Compute open-chord percentage for the actually chosen capo
  const totalDur = effectiveChords.reduce((sum, s) => sum + Math.max(0.1, s.end - s.start), 0) || 1;
  let openDur = 0;
  for (const s of effectiveChords) {
    const dur = Math.max(0.1, s.end - s.start);
    const trans = transposeChord(s.chord, effectiveCapo);
    const parts = parseChordParts(trans);
    const triad = parts
      ? parts.root + (parts.suffix.startsWith('m') && !parts.suffix.startsWith('maj') ? 'm' : '')
      : trans;
    if (OPEN_CAMPFIRE_CHORDS.has(triad)) openDur += dur;
    else if (COMMON_GUITAR_CHORDS.has(triad)) openDur += dur * 0.5;
  }
  const openChordPercent = Math.round((openDur / totalDur) * 100);
  const format: GuitarSheetFormat = options.format || 'chords_over_lyrics';

  const markdown = renderGuitarSheetMarkdown({
    title: cleanTitle,
    artist: options.artist || DEFAULT_ARTIST,
    bpm: chordsData.bpm,
    capo: effectiveCapo,
    originalCapoRecommendation: recommendedCapo,
    originalKey: optimalCapo.originalKey,
    playableKey: effectivePlayableKey,
    openChordPercent,
    capoAlternatives: optimalCapo.alternatives,
    simplifyChords,
    language: lyricsData.language,
    usedVocalStem: lyricsData.usedVocalStem,
    format,
    chords: effectiveChords,
    lyricSegments: finalLyricSegments
  });

  // 4. Write Markdown file to disk
  const outPath = options.outputPath
    ? path.resolve(options.outputPath)
    : resolveDefaultMarkdownPath(resolvedFile, cleanTitle);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, markdown, 'utf8');

  const chordsUsed = Array.from(
    new Set(effectiveChords.map(c => formatGuitarChordName(transposeChord(c.chord, effectiveCapo))))
  );

  return {
    status: 'success',
    title: cleanTitle,
    sourceFile: resolvedFile,
    markdownPath: outPath,
    bpm: chordsData.bpm,
    originalKey: optimalCapo.originalKey,
    playableKey: effectivePlayableKey,
    capo: effectiveCapo,
    recommendedCapo,
    openChordPercent,
    capoAlternatives: optimalCapo.alternatives,
    simplifyChords,
    usedCustomLyrics: Boolean(options.customLyrics && options.customLyrics.trim().length > 0),
    whisperModel: lyricsData.model || requestedModel,
    format,
    detectedLanguage: lyricsData.language || 'unknown',
    usedVocalStem: Boolean(lyricsData.usedVocalStem),
    chordsCount: effectiveChords.length,
    chordsUsed,
    lyricSegmentsCount: finalLyricSegments.length,
    markdown
  };
}

export async function generateGuitarSheet(targetPath: string, options: GuitarSheetOptions = {}) {
  const { files, isSingleFile } = resolveAudioFiles(targetPath);
  if (files.length === 0) {
    throw new Error(`No audio files found at: ${targetPath}`);
  }

  if (isSingleFile) {
    return generateGuitarSheetForFile(files[0], options);
  }

  const sheets = [];
  for (const file of files) {
    const perFileOptions: GuitarSheetOptions = { ...options };
    if (options.outputPath) {
      const cleanName = path
        .basename(file, path.extname(file))
        .replace(/^\d+[\s_-]*/, '')
        .trim();
      perFileOptions.outputPath = path.join(path.resolve(options.outputPath), `${cleanName}.md`);
    }
    const res = await generateGuitarSheetForFile(file, perFileOptions);
    sheets.push({
      title: res.title,
      markdownPath: res.markdownPath,
      bpm: res.bpm,
      capo: res.capo,
      detectedLanguage: res.detectedLanguage,
      chordsUsed: res.chordsUsed,
      lyricSegmentsCount: res.lyricSegmentsCount
    });
  }

  return {
    status: 'success',
    scope: 'directory',
    generatedCount: sheets.length,
    sheets
  };
}
