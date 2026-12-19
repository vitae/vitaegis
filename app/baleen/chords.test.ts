import { describe, expect, it } from 'vitest';
import { BARS, CHORDS, HIGH, LOW, SECTIONS, chord, matches, nameOf, toMidiFile } from './chords';

describe('baleen chords', () => {
  it('keeps every voicing on white keys inside the 49-key range', () => {
    const white = [0, 2, 4, 5, 7, 9, 11];
    for (const c of CHORDS) {
      for (const n of [...c.right, c.left]) {
        expect(n).toBeGreaterThanOrEqual(LOW);
        expect(n).toBeLessThanOrEqual(HIGH);
        expect(white).toContain(n % 12);
      }
    }
  });

  it('only references known chords', () => {
    const ids = CHORDS.map((c) => c.id);
    for (const id of [...BARS.flat(), ...SECTIONS.flatMap((s) => s.loop)]) expect(ids).toContain(id);
    expect(BARS).toHaveLength(59);
  });

  it('matches a chord in any octave or inversion, with the left-hand root', () => {
    expect(matches(chord('Am'), [45, 57, 60, 64])).toBe(true);
    expect(matches(chord('Am'), [60, 64, 69])).toBe(true);
    expect(matches(chord('Am'), [57, 60])).toBe(false);
    expect(matches(chord('F'), [53, 57, 60, 64])).toBe(false);
    expect(matches(chord('Fmaj7'), [41, 53, 57, 60, 64])).toBe(true);
  });

  it('names what is held', () => {
    expect(nameOf([52, 55, 59])).toBe('Em');
    expect(nameOf([48, 52, 55])).toBe('C');
    expect(nameOf([60, 61, 62])).toBeNull();
    expect(nameOf([60])).toBeNull();
  });

  it('writes a valid single-track MIDI file', () => {
    const bytes = toMidiFile([
      { t: 0, on: true, note: 57, vel: 100 },
      { t: 500, on: false, note: 57, vel: 0 },
    ]);
    const text = String.fromCharCode(...bytes);
    expect(text.slice(0, 4)).toBe('MThd');
    expect(text.slice(14, 18)).toBe('MTrk');
    expect(bytes.length).toBe(22 + ((bytes[18] << 24) | (bytes[19] << 16) | (bytes[20] << 8) | bytes[21]));
    expect([...bytes.slice(29, 33)]).toEqual([0, 0x90, 57, 100]);
    expect([...bytes.slice(33, 38)]).toEqual([0x83, 0x60, 0x80, 57, 0]);
    expect([...bytes.slice(-4)]).toEqual([0, 0xff, 0x2f, 0]);
  });
});
