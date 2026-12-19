export type Chord = {
  id: string;
  letters: string;
  right: number[];
  left: number;
  use: string;
};

export const LOW = 36;
export const HIGH = 84;

export const CHORDS: Chord[] = [
  { id: 'Am', letters: 'A C E', right: [57, 60, 64], left: 45, use: 'Home chord. Most phrases start or end here.' },
  { id: 'F', letters: 'F A C', right: [53, 57, 60], left: 41, use: 'Follows Am through most of the piece.' },
  { id: 'Em', letters: 'E G B', right: [52, 55, 59], left: 40, use: 'Third chord of the main loop.' },
  { id: 'Fmaj7', letters: 'F A C E', right: [53, 57, 60, 64], left: 41, use: 'F with an E on top. Lead section and the ending.' },
  { id: 'Fmaj9', letters: 'F A C E G', right: [53, 57, 60, 64, 67], left: 41, use: 'Fmaj7 plus a G. Bar 11 only; plain Fmaj7 also works.' },
  { id: 'Dm', letters: 'D F A', right: [50, 53, 57], left: 38, use: 'Bar 1 only, right after Em.' },
  { id: 'A11', letters: 'A D E G B', right: [57, 62, 64, 67, 71], left: 45, use: 'Bars 51 and 55. Open voicing with no C.' },
];

const EXTRA: { id: string; pcs: number[] }[] = [
  { id: 'C', pcs: [0, 4, 7] },
  { id: 'G', pcs: [7, 11, 2] },
  { id: 'Am7', pcs: [9, 0, 4, 7] },
  { id: 'Dm7', pcs: [2, 5, 9, 0] },
];

export type Section = { id: string; title: string; bars: string; feel: string; loop: string[] };

export const SECTIONS: Section[] = [
  {
    id: 'lead',
    title: 'Lead',
    bars: 'Bars 1 to 18',
    feel: 'One chord per bar under the high melody.',
    loop: ['Am', 'Fmaj7', 'Em', 'F'],
  },
  {
    id: 'held',
    title: 'Held notes',
    bars: 'Bars 19 to 34',
    feel: 'Slow changes. Em lasts two bars before Am comes back.',
    loop: ['F', 'Em', 'Am'],
  },
  {
    id: 'ending',
    title: 'Bass and ending',
    bars: 'Bars 35 to 59',
    feel: 'The same three chords, then Fmaj7 and A11 in the last ten bars.',
    loop: ['Fmaj7', 'Em', 'A11', 'Am'],
  },
];

export const BARS: string[][] = [
  ['Em', 'Dm'], ['Am'], ['Fmaj7'], ['Em'], ['F'], ['Am'], ['Fmaj7'], ['Em'], ['F'], ['Am'],
  ['Fmaj9'], ['Em'], ['F'], ['Am'], ['Fmaj7'], ['Em'], ['F'], ['Am'], ['F'], ['Em'],
  [], ['Am'], ['F'], ['Em'], [], ['Am'], ['F'], ['Em'], [], ['Am'],
  ['F'], ['Em'], [], ['Am'], ['F'], ['Em'], [], ['Am'], ['F'], ['Em'],
  [], ['Am'], [], ['Em'], [], ['Am'], ['Em'], [], [], ['Fmaj7'],
  ['Em', 'A11'], [], ['Am'], ['Fmaj7'], ['Em', 'A11'], [], ['Am'], ['Fmaj7'], [],
];

export const chord = (id: string) => CHORDS.find((c) => c.id === id) as Chord;

const pcs = (notes: number[]) => [...new Set(notes.map((n) => ((n % 12) + 12) % 12))].sort((a, b) => a - b);
const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export function matches(c: Chord, held: number[]): boolean {
  return same(pcs(c.right), pcs(held));
}

export function nameOf(held: number[]): string | null {
  const h = pcs(held);
  if (h.length < 3) return null;
  const known = CHORDS.find((c) => same(pcs(c.right), h));
  if (known) return known.id;
  return EXTRA.find((c) => same(pcs(c.pcs), h))?.id ?? null;
}

export type NoteEvent = { t: number; on: boolean; note: number; vel: number };

const vlq = (n: number) => {
  const out = [n & 0x7f];
  let rest = n >> 7;
  while (rest > 0) {
    out.unshift((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  return out;
};

export function toMidiFile(events: NoteEvent[], bpm = 120): Uint8Array<ArrayBuffer> {
  const ppq = 480;
  const us = Math.round(60_000_000 / bpm);
  const track: number[] = [0, 0xff, 0x51, 0x03, (us >> 16) & 255, (us >> 8) & 255, us & 255];
  let last = 0;
  for (const e of [...events].sort((a, b) => a.t - b.t)) {
    const tick = Math.max(last, Math.round((e.t / 60_000) * bpm * ppq));
    track.push(...vlq(tick - last), e.on ? 0x90 : 0x80, e.note & 127, e.on ? e.vel & 127 : 0);
    last = tick;
  }
  track.push(0, 0xff, 0x2f, 0);
  const n = track.length;
  return Uint8Array.from([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, ppq >> 8, ppq & 255,
    0x4d, 0x54, 0x72, 0x6b, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255,
    ...track,
  ]);
}
