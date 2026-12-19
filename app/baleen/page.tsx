import type { Metadata } from 'next';
import Link from 'next/link';
import BaleenTrainer from './BaleenTrainer';
import { BARS, CHORDS } from './chords';

const title = 'Baleen on Keys | VITAEGIS';
const description =
  'Learn the chords of Tipper’s Baleen on a keyboard synth: seven white-key chords, three loops, and a 49-key MIDI trainer for writing your own.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/baleen' },
  openGraph: { title, description, type: 'website' },
};

const label = 'text-[11px] font-semibold uppercase tracking-[0.25em] text-vitae-green';
const box = 'rounded-2xl border border-[#00ff00]/30 p-5 sm:p-8';

const FACTS = [
  ['Key', 'A minor'],
  ['Keys used', 'White only'],
  ['Tempo', '120 bpm'],
  ['Time', '4/4'],
];

const ABLETON: { step: string; text: string }[] = [
  {
    step: 'Plug in',
    text: 'Connect the Arturia to the PC by USB. It powers from the cable and needs no driver.',
  },
  {
    step: 'Turn it on in Live',
    text: 'Open Settings (Preferences in Live 11), then Link, Tempo & MIDI. Under Control Surface pick the entry that matches the name printed on your Arturia if Live lists one, and set Input and Output to the Arturia port. In the MIDI ports list, switch Track on for the Arturia input.',
  },
  {
    step: 'Load the lead',
    text: 'Make a MIDI track and drop Wavetable on it. Pick a sine or soft triangle table, add a little glide, a long release, and reverb or delay after it. Arm the track and the keys play it.',
  },
  {
    step: 'Load the bass',
    text: 'Make a second MIDI track with its own Wavetable: a sine or sub-heavy table, mono, short glide, a touch of saturation. Play it one or two octaves below the chords.',
  },
  {
    step: 'Record the loop',
    text: 'Set the tempo to 120. Record Am, Fmaj7, Em, F at one bar each into a four-bar clip, then loop it and play over the top.',
  },
  {
    step: 'Write your own',
    text: 'Reorder the same chords, change how long each one lasts, or swap F for Dm. Stay on the white keys and every note fits. Ideas recorded on this page drop straight onto a MIDI track as a .mid file.',
  },
];

export default function BaleenPage() {
  return (
    <main
      className="min-h-screen w-full bg-black text-left text-white"
      style={{ fontFamily: "'Jost', sans-serif" }}
    >
      <div className="mx-auto max-w-4xl px-4 pb-32 pt-10 sm:px-6">
        <Link href="/music" className={`${label} hover:text-white`}>
          Music
        </Link>

        <header className="py-16 text-center">
          <p className={label}>Vitaegis Music · Tipper</p>
          <h1
            className="mt-4 text-5xl font-bold uppercase tracking-[0.18em] text-vitae-green sm:text-7xl"
            style={{ textShadow: '0 0 24px rgba(0,255,0,0.45)' }}
          >
            Baleen
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg font-light text-white/70">
            The chords of Baleen on a keyboard synth: seven chords, three loops, all on the white keys.
          </p>
          <dl className="mx-auto mt-8 grid max-w-2xl grid-cols-2 gap-3 sm:grid-cols-4">
            {FACTS.map(([k, v]) => (
              <div key={k} className="rounded-xl border border-white/15 px-3 py-3">
                <dt className={label}>{k}</dt>
                <dd className="mt-1 text-lg font-light">{v}</dd>
              </div>
            ))}
          </dl>
        </header>

        <BaleenTrainer />

        <section id="chords" className={`${box} mt-6`}>
          <p className={label}>The seven chords</p>
          <ul className="mt-4 divide-y divide-white/10">
            {CHORDS.map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline gap-x-6 gap-y-1 py-3">
                <span className="w-24 text-2xl font-bold tracking-[0.08em]">{c.id}</span>
                <span className="w-32 font-mono tracking-[0.3em] text-vitae-green">{c.letters}</span>
                <span className="font-light text-white/70">{c.use}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 font-light text-white/70">
            Right hand plays the chord near middle C. Left hand plays the chord’s letter name lower down: A for Am
            and A11, F for every F chord, E for Em, D for Dm.
          </p>
        </section>

        <details id="bars" className={`${box} mt-6`}>
          <summary className="cursor-pointer list-none">
            <p className={label}>Bar by bar · 59 bars</p>
            <p className="mt-2 font-light text-white/70">
              Where each chord lands on the lead sheet. A dot means keep holding the last chord. Open the map.
            </p>
          </summary>
          <ol className="mt-6 grid grid-cols-4 gap-2 sm:grid-cols-8">
            {BARS.map((bar, i) => (
              <li key={i} className="rounded-lg border border-white/15 px-2 py-2 text-center">
                <span className="block font-mono text-[10px] text-vitae-green/80">{i + 1}</span>
                <span className="block text-sm font-semibold">{bar.length ? bar.join(' ') : '·'}</span>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-sm font-light text-white/50">
            Bar 57 is a short two-beat bar. The tempo eases to 118 around bar 31.
          </p>
        </details>

        <section id="ableton" className={`${box} mt-6`}>
          <p className={label}>Arturia 49 into Ableton Live</p>
          <ol className="mt-4 divide-y divide-white/10">
            {ABLETON.map((s, i) => (
              <li key={s.step} className="flex gap-4 py-3">
                <span className="w-7 shrink-0 text-right font-mono text-sm leading-7 text-vitae-green/80">
                  {String(i + 1).padStart(2, '0')}
                </span>
                <span>
                  <span className="block text-lg font-semibold">{s.step}</span>
                  <span className="block font-light text-white/70">{s.text}</span>
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-sm font-light text-white/50">
            If Live gets no notes while this page is connected, close this tab first. On Windows one app at a time may
            hold the keyboard.
          </p>
        </section>

        <p className="mt-10 text-sm font-light text-white/50">
          Chords from a Songscription lead sheet of Tipper’s Baleen, from Jettison Mind Hatch. The melody is not
          reproduced here. Check anything that sounds off against the recording.
        </p>
      </div>
    </main>
  );
}
