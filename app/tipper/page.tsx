import type { Metadata } from 'next';
import Link from 'next/link';
import { FAVORITES, count, threads, type Kind } from './data';

const title = 'Tipper | VITAEGIS';
const description = 'Favorite Tipper sets, what they share, and setlists in running order.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/tipper' },
  openGraph: { title, description, type: 'website' },
};

type Setlist = { name: string; tracks: string[] };

const SETLISTS: Setlist[] = [
  {
    name: 'RRX25DOWN',
    tracks: [
      'Goldilocks Zone',
      'Gulch VIP',
      'Vection VIP',
      'Exit Chapel Perilous',
      'Rare & Plentiful VIP',
      'Relish the Trough',
      'Whomi VIP',
      'Permatemp VIP',
      'Kites Couldn’t Even',
      'Lorenzo Senni – Canone Infinito (Tipper Remix) VIP?',
      'Preparations For Departure',
      'Ever Decreasing Circles',
      'Mason VIP',
      'Meadow Foam?',
      'Scaffolder',
      'Wookstock',
      'Uptrick VIP',
      'SinBanshee VIP',
      'Pono',
      'Sorus',
      'Magpies?',
      'Little Peeks',
      'Minimal Thoughts of Reason',
      'Neuron Huskie',
    ],
  },
];

const label = 'text-[11px] font-semibold uppercase tracking-[0.25em] text-vitae-green';
const box = 'rounded-2xl border border-[#00ff00]/30 p-5 sm:p-8';

const KIND: Record<Kind, string> = {
  released: 'Released',
  vip: 'VIP',
  unreleased: 'Unreleased',
  id: 'Unidentified',
};
const KINDS = Object.keys(KIND) as Kind[];
const THREADS = threads(FAVORITES);
const TOTAL = FAVORITES.reduce((n, s) => n + s.tracks.length, 0);

export default function TipperPage() {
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
          <p className={label}>Vitaegis Music</p>
          <h1
            className="mt-4 text-5xl font-bold uppercase tracking-[0.18em] text-vitae-green sm:text-7xl"
            style={{ textShadow: '0 0 24px rgba(0,255,0,0.45)' }}
          >
            Tipper
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg font-light text-white/70">
            Favorite sets, what they share, and setlists in running order.
          </p>
        </header>

        <section id="favorites" className="space-y-6">
          <p className={label}>
            Favorites · {FAVORITES.length} sets · {TOTAL} tracks
          </p>
          {FAVORITES.map((set) => (
            <details key={set.code} id={set.code.toLowerCase().replace('·', '-')} className={box}>
              <summary className="cursor-pointer list-none">
                <p className={label}>
                  {set.night} · {set.type} · {set.tracks.length} tracks
                </p>
                <h2 className="mt-2 text-3xl font-bold tracking-[0.08em]">{set.code}</h2>
                <p className="mt-2 text-white/70">
                  {set.date} · {set.venue}
                </p>
                <p className="mt-4 text-lg font-light text-white/90">{set.read}</p>
                <p className="mt-4 flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs uppercase tracking-widest text-white/60">
                  {KINDS.filter((k) => count(set, k) > 0).map((k) => (
                    <span key={k}>
                      <span className="text-vitae-green">{count(set, k)}</span> {KIND[k]}
                    </span>
                  ))}
                </p>
                <p className={`${label} mt-5`}>Open setlist</p>
              </summary>
              <ol className="mt-6 divide-y divide-white/10">
                {set.tracks.map((track, i) => (
                  <li key={`${i}-${track.t}`} className="flex gap-4 py-2.5">
                    <span className="w-7 shrink-0 text-right font-mono text-sm leading-7 text-vitae-green/80">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <span>
                      <span className="text-lg font-light text-white/90">{track.t}</span>
                      <span className="block text-xs uppercase tracking-widest text-white/45">
                        {[track.kind === 'released' ? null : KIND[track.kind], track.n]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
              <a
                href={set.source}
                target="_blank"
                rel="noopener noreferrer"
                className={`${label} mt-6 inline-block hover:text-white`}
              >
                Source: nunu.tips
              </a>
            </details>
          ))}
        </section>

        <section id="threads" className={`${box} my-6`}>
          <p className={label}>Threads · {THREADS.length} tracks in more than one favorite</p>
          <ul className="mt-6 divide-y divide-white/10">
            {THREADS.map((th) => (
              <li key={th.title} className="flex flex-wrap items-baseline justify-between gap-x-6 py-2.5">
                <span className="text-lg font-light text-white/90">{th.title}</span>
                <span className="font-mono text-xs tracking-widest text-vitae-green/80">
                  {th.codes.join('  ')}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <p className={`${label} mb-6`}>My lists</p>

        {SETLISTS.map((set) => (
          <section
            key={set.name}
            id={set.name.toLowerCase()}
            className={box}
          >
            <p className={label}>Setlist · {set.tracks.length} tracks</p>
            <h2 className="mt-2 text-3xl font-bold tracking-[0.08em]">{set.name}</h2>
            <ol className="mt-6 divide-y divide-white/10">
              {set.tracks.map((track, i) => (
                <li key={`${i}-${track}`} className="flex gap-4 py-2.5">
                  <span className="w-7 shrink-0 text-right font-mono text-sm leading-7 text-vitae-green/80">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="text-lg font-light text-white/90">{track}</span>
                </li>
              ))}
            </ol>
          </section>
        ))}

        <p className="mt-10 text-sm font-light text-white/50">
          Setlist data from{' '}
          <a href="https://www.nunu.tips/" target="_blank" rel="noopener noreferrer" className="text-vitae-green hover:text-white">
            NuNu.tips
          </a>
          , the fan archive compiled by Ethan Russell, the Tipper Fam and Nick Todd. A question mark
          means the archive is unsure of the title.
        </p>
      </div>
    </main>
  );
}
