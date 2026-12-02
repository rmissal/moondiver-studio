import { describe, it, expect } from 'vitest';
import {
  transposeChord,
  formatGuitarChordName,
  getChordShape,
  formatTimestamp,
  detectSongKey,
  simplifyChordProgression,
  formatSegmentChordLabel,
  findOptimalGuitarCapo,
  alignCustomLyricsToTimestamps,
  alignLineChordsOverLyrics,
  alignLineChordPro,
  alignChordsAndLyrics,
  renderGuitarSheetMarkdown,
  type ChordSegment,
  type LyricSegment
} from '../lib/guitar_sheet';

describe('Guitar Chord + Lyrics Sheet Engine', () => {
  it('transposes major, minor, flat, and extended chords accurately for a given capo', () => {
    expect(transposeChord('Bm', 2)).toBe('Am');
    expect(transposeChord('G', 2)).toBe('F');
    expect(transposeChord('D', 2)).toBe('C');
    expect(transposeChord('A', 2)).toBe('G');
    expect(transposeChord('Bb', 1)).toBe('A');
    expect(transposeChord('F#m7', 2)).toBe('Em7');
    expect(transposeChord('Cadd9', 0)).toBe('Cadd9');
    expect(transposeChord('C', 12)).toBe('C');
  });

  it('returns standard guitar fretboard shapes with triad fallback', () => {
    expect(getChordShape('Am')).toBe('x02210');
    expect(getChordShape('G')).toBe('320003');
    expect(getChordShape('Cadd9')).toBe('x32033');
    expect(getChordShape('Gmaj9')).toBe('320003'); // Falls back to G major triad
  });

  it('formats timestamps cleanly as M:SS', () => {
    expect(formatTimestamp(0)).toBe('0:00');
    expect(formatTimestamp(7.9)).toBe('0:07');
    expect(formatTimestamp(125.4)).toBe('2:05');
  });

  it('aligns chords directly above the exact word column without overlapping labels', () => {
    const segment: LyricSegment = {
      start: 10.0,
      end: 14.0,
      text: 'Heute endlich seh ich klar',
      words: [
        { word: 'Heute', start: 10.0, end: 10.8 },
        { word: 'endlich', start: 10.9, end: 11.7 },
        { word: 'seh', start: 11.8, end: 12.2 },
        { word: 'ich', start: 12.3, end: 12.7 },
        { word: 'klar', start: 12.8, end: 13.8 }
      ]
    };
    const chords: ChordSegment[] = [
      { start: 10.0, end: 12.2, chord: 'Bm' },
      { start: 12.3, end: 14.5, chord: 'G' }
    ];

    const { chordLine, lyricLine } = alignLineChordsOverLyrics(segment, chords, 2, true);
    expect(lyricLine).toBe('Heute endlich seh ich klar');
    // Bm -> Am at col 0 ('Heute'), G -> F at word 'ich' (index 18)
    expect(chordLine.indexOf('Am')).toBe(0);
    expect(chordLine.indexOf('F')).toBe(lyricLine.indexOf(' ich ') + 1);
  });

  it('renders ChordPro inline chord tags at word boundaries', () => {
    const segment: LyricSegment = {
      start: 10.0,
      end: 14.0,
      text: 'Heute endlich klar',
      words: [
        { word: 'Heute', start: 10.0, end: 11.0 },
        { word: 'endlich', start: 11.1, end: 12.2 },
        { word: 'klar', start: 12.5, end: 13.8 }
      ]
    };
    const chords: ChordSegment[] = [
      { start: 10.0, end: 12.4, chord: 'C' },
      { start: 12.5, end: 14.5, chord: 'G' }
    ];

    const line = alignLineChordPro(segment, chords, 0, true);
    expect(line).toBe('[C]Heute endlich [G]klar');
  });

  it('inserts Intro, Instrumental break, and Outro sections around sung lyrics', () => {
    const chords: ChordSegment[] = [
      { start: 0.0, end: 3.0, chord: 'Am' },
      { start: 3.0, end: 6.0, chord: 'F' },
      { start: 6.0, end: 10.0, chord: 'C' },
      { start: 10.0, end: 14.0, chord: 'G' },
      { start: 14.0, end: 18.0, chord: 'Am' },
      { start: 18.0, end: 22.0, chord: 'F' },
      { start: 22.0, end: 28.0, chord: 'C' }
    ];
    const lyrics: LyricSegment[] = [
      {
        start: 6.2,
        end: 9.8,
        text: 'First verse line',
        words: [
          { word: 'First', start: 6.2, end: 7.2 },
          { word: 'verse', start: 7.3, end: 8.5 },
          { word: 'line', start: 8.6, end: 9.8 }
        ]
      },
      {
        start: 18.2,
        end: 21.5,
        text: 'Second verse after solo',
        words: [
          { word: 'Second', start: 18.2, end: 19.0 },
          { word: 'verse', start: 19.1, end: 19.8 },
          { word: 'after', start: 19.9, end: 20.5 },
          { word: 'solo', start: 20.6, end: 21.5 }
        ]
      }
    ];

    const blocks = alignChordsAndLyrics(chords, lyrics, { capo: 0 });
    expect(blocks.map(b => b.type)).toEqual([
      'instrumental',
      'lyric_stanza',
      'instrumental',
      'lyric_stanza',
      'instrumental'
    ]);
    expect(blocks[0].label).toBe('Intro');
    expect(blocks[2].label).toContain('Instrumental');
    expect(blocks[4].label).toContain('Outro');
  });

  it('renders a complete printable Markdown guitar sheet with metadata and chord reference', () => {
    const md = renderGuitarSheetMarkdown({
      title: 'Heute Endlich',
      artist: 'SinnTaucher',
      bpm: 172,
      capo: 2,
      originalCapoRecommendation: 2,
      language: 'de',
      usedVocalStem: true,
      format: 'chords_over_lyrics',
      chords: [
        { start: 0.0, end: 4.0, chord: 'Bm' },
        { start: 4.0, end: 8.0, chord: 'G' }
      ],
      lyricSegments: [
        {
          start: 4.1,
          end: 7.8,
          text: 'Heute endlich seh ich klar',
          words: [
            { word: 'Heute', start: 4.1, end: 5.0 },
            { word: 'endlich', start: 5.1, end: 6.0 },
            { word: 'seh', start: 6.1, end: 6.6 },
            { word: 'ich', start: 6.7, end: 7.1 },
            { word: 'klar', start: 7.2, end: 7.8 }
          ]
        }
      ]
    });

    expect(md).toContain('# 🎸 Heute Endlich');
    expect(md).toContain('**Artist:** SinnTaucher');
    expect(md).toContain('**BPM:** 172');
    expect(md).toContain('**Capo:** Fret 2');
    expect(md).toContain('**Source:** Isolated Vocal Stem');
    expect(md).toContain('**Am** `x02210`');
    expect(md).toContain('**F** `133211`');
    expect(md).toContain('[Intro]');
    expect(md).toContain('Heute endlich seh ich klar');
  });

  it('formats guitar-friendly enharmonic flat names and looks up flat shapes', () => {
    expect(formatGuitarChordName('A#')).toBe('Bb');
    expect(formatGuitarChordName('D#m')).toBe('Ebm');
    expect(formatGuitarChordName('G#')).toBe('Ab');
    expect(formatGuitarChordName('F#m')).toBe('F#m');
    expect(getChordShape('Bb')).toBe('x13331');
    expect(getChordShape('Eb')).toBe('x68886');
  });

  it('simplifies jazz/sus/add9 extensions into clean campfire triads and filters brief chromatic glitches', () => {
    const rawChords: ChordSegment[] = [
      { start: 0, end: 2, chord: 'Am' },
      { start: 2, end: 4, chord: 'Am7' },
      { start: 4, end: 6, chord: 'Asus4' }, // Adjacent to Am -> collapses to Am
      { start: 6, end: 8, chord: 'Cadd9' },
      { start: 8, end: 10, chord: 'Csus4' },
      { start: 10, end: 11.2, chord: 'G#maj7' }, // Short chromatic vocal-slide glitch (< 1.4s)
      { start: 11.2, end: 15, chord: 'Fmaj7' },
      { start: 15, end: 19, chord: 'Gsus4' },
      { start: 19, end: 23, chord: 'Am' }
    ];

    const simplified = simplifyChordProgression(rawChords);
    expect(simplified.map(c => c.chord)).toEqual(['Am', 'C', 'F', 'G', 'Am']);
    expect(simplified[0].start).toBe(0);
    expect(simplified[0].end).toBe(6);
    // Preserves playable guitar color voicings in parentheses (e.g. F -> F (Fmaj7), G -> G (Gsus4))
    expect(formatSegmentChordLabel(simplified[2], 0)).toBe('F (Fmaj7)');
    expect(formatSegmentChordLabel(simplified[3], 0)).toBe('G (Gsus4)');
  });

  it('computes optimal playable guitar Capo (frets 0-7) maximizing open campfire shapes', () => {
    // Song in Dm: Dm -> Bb -> F -> C (best played with Capo 5 as Am -> F -> C -> G!)
    const dmSong: ChordSegment[] = [
      { start: 0, end: 4, chord: 'Dm' },
      { start: 4, end: 8, chord: 'A#' },
      { start: 8, end: 12, chord: 'F' },
      { start: 12, end: 16, chord: 'C' },
      { start: 16, end: 20, chord: 'Dm' }
    ];

    const keyInfo = detectSongKey(dmSong);
    expect(keyInfo.key).toBe('Dm');

    const optimal = findOptimalGuitarCapo(dmSong);
    expect(optimal.capo).toBe(5);
    expect(optimal.originalKey).toBe('Dm');
    expect(optimal.playableKey).toBe('Am');
    expect(optimal.openChordPercent).toBeGreaterThanOrEqual(80);
    expect(optimal.alternatives.length).toBe(2);
  });

  it('aligns verbatim custom Suno lyrics with [Section] headers onto fuzzy Whisper word timestamps', () => {
    const whisperSegments: LyricSegment[] = [
      {
        start: 10.0,
        end: 15.0,
        text: 'Dezemberlich weich und still entfach',
        words: [
          { word: 'Dezemberlich', start: 10.0, end: 11.2 },
          { word: 'weich', start: 11.4, end: 12.0 },
          { word: 'und', start: 12.1, end: 12.4 },
          { word: 'still', start: 12.5, end: 13.3 },
          { word: 'entfach', start: 13.4, end: 15.0 }
        ]
      },
      {
        start: 16.0,
        end: 20.0,
        text: 'Das glatt in der Hand',
        words: [
          { word: 'Das', start: 16.0, end: 16.5 },
          { word: 'glatt', start: 16.6, end: 17.5 },
          { word: 'in', start: 17.6, end: 18.0 },
          { word: 'der', start: 18.1, end: 18.6 },
          { word: 'Hand', start: 18.7, end: 20.0 }
        ]
      }
    ];

    const customSuno = `[Chorus]\nDezemberlicht, weich und still entfacht\n\n[Outro Line]\nDas Glas in der Hand`;
    const aligned = alignCustomLyricsToTimestamps(customSuno, whisperSegments);

    expect(aligned).toHaveLength(2);
    expect(aligned[0].sectionLabel).toBe('Chorus');
    expect(aligned[0].text).toBe('Dezemberlicht, weich und still entfacht');
    expect(aligned[0].words?.[0].start).toBe(10.0); // Matched 'Dezemberlicht' to 'Dezemberlich'
    expect(aligned[1].sectionLabel).toBe('Outro Line');
    expect(aligned[1].text).toBe('Das Glas in der Hand');
    expect(aligned[1].words?.[4].end).toBe(20.0);

    const blocks = alignChordsAndLyrics(
      [
        { start: 10.0, end: 15.5, chord: 'C' },
        { start: 15.5, end: 21.0, chord: 'Am' }
      ],
      aligned,
      { capo: 0 }
    );
    expect(blocks.some(b => b.label === 'Chorus')).toBe(true);
    expect(blocks.some(b => b.label === 'Outro Line')).toBe(true);
  });
});
