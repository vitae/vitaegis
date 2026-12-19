import type { Metadata } from 'next';
import Nfl from '../kalshirust/Nfl';
import { Section } from '../kalshirust/ui';
import kalshiStyles from '../kalshi/kalshi.module.css';

const DESCRIPTION =
  'Every open Kalshi NFL leg and combo for the next games, a stats chance beside Kalshi’s price, and the tracker of how each pick did.';

export const metadata: Metadata = {
  title: 'NFL | VITAEGIS',
  description: DESCRIPTION,
  openGraph: { title: 'NFL | VITAEGIS', description: DESCRIPTION, type: 'website' },
};

const PICKS = [
  {
    n: 1,
    legs: 'Emanuel Wilson 25+ rush yds (SEA @ PHI, Sat 12 PM) + Jared Goff 175+ pass yds (DET @ MIN, Sun 3:20 PM)',
    chance: 69,
    price: 57,
    pays: 8.8,
    max: 63,
  },
  {
    n: 2,
    legs: 'Jakobi Meyers 20+ rec yds (JAX @ HOU, Sun 8 AM) + Jordan Mason 20+ rush yds (DET @ MIN, Sun 3:20 PM)',
    chance: 79,
    price: 56,
    pays: 8.9,
    max: 72,
  },
  {
    n: 3,
    legs: 'Jakobi Meyers 20+ rec yds + Henry 25+ rec yds (NE @ KC, Mon 3:15 PM)',
    chance: 62,
    price: 36,
    pays: 13.9,
    max: 56,
  },
  {
    n: 4,
    legs: 'Jakobi Meyers 20+ rec yds + Jared Goff 175+ pass yds',
    chance: 77,
    price: 56,
    pays: 8.9,
    max: 70,
  },
  {
    n: 5,
    legs: 'Jordan Mason 25+ rush yds + Caleb Douglas 25+ rec yds (MIA @ GB, Sun 8 AM)',
    chance: 67,
    price: 58,
    pays: 8.6,
    max: 61,
  },
];

function NflLogo() {
  return (
    <svg
      viewBox="0 0 120 120"
      role="img"
      aria-label="Vitaegis NFL"
      className="h-24 w-24 sm:h-28 sm:w-28 drop-shadow-[0_0_14px_rgba(0,255,0,0.7)]"
    >
      <path
        d="M60 6 106 22v36c0 29-19 49-46 58C33 107 14 87 14 58V22z"
        fill="#000"
        stroke="#00ff00"
        strokeWidth="3"
      />
      <g transform="rotate(-35 60 50)">
        <ellipse cx="60" cy="50" rx="30" ry="17" fill="none" stroke="#ff00ff" strokeWidth="3" />
        <path d="M60 41v18M53 45v10M67 45v10" stroke="#ff00ff" strokeWidth="2.5" />
        <path d="M32 50h10M78 50h10" stroke="#ff00ff" strokeWidth="2.5" />
      </g>
      <text
        x="60"
        y="94"
        textAnchor="middle"
        fontSize="24"
        fontWeight="700"
        letterSpacing="3"
        fill="#00ff00"
        fontFamily="Jost, Arial, sans-serif"
      >
        NFL
      </text>
    </svg>
  );
}

export default function NflPage() {
  return (
    <main
      className={`lens min-h-screen w-full bg-black text-left text-white ${kalshiStyles.numeric}`}
    >
      <div className="mx-auto max-w-7xl px-4 pb-28 pt-8 sm:px-6">
        <header className="flex flex-col items-center text-center">
          <NflLogo />
          <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.25em] text-vitae-green">
            Vitaegis · Kalshi · Football
          </p>
          <h1 className="mt-1 text-3xl font-semibold leading-tight tracking-[0.08em] sm:text-4xl">
            NFL
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-white/60">{DESCRIPTION}</p>
        </header>

        <Section
          id="picks"
          index="01"
          title="Our $5 combo picks"
          note="Planned picks, bought by hand in the Kalshi app. This page does not place bets and doesn't know which were bought or at what price. Chance is our stats estimate; buy at the max price or lower. Times are Honolulu."
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <th className="py-1 pr-3">#</th>
                  <th className="py-1 pr-3">Combo</th>
                  <th className="py-1 pr-3 text-right">Chance</th>
                  <th className="py-1 pr-3 text-right">Legs cost</th>
                  <th className="py-1 pr-3 text-right">Max price</th>
                  <th className="py-1 text-right">$5 pays about</th>
                </tr>
              </thead>
              <tbody>
                {PICKS.map((p) => (
                  <tr key={p.n} className="border-t border-white/5">
                    <td className="py-1.5 pr-3 text-vitae-green">{p.n}</td>
                    <td className="py-1.5 pr-3">{p.legs}</td>
                    <td className="py-1.5 pr-3 text-right text-vitae-green">{p.chance}%</td>
                    <td className="py-1.5 pr-3 text-right">{p.price}¢</td>
                    <td className="py-1.5 pr-3 text-right">{p.max}¢</td>
                    <td className="py-1.5 text-right">${p.pays.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <Section
          id="nfl"
          index="02"
          title="NFL picks: legs, combos and the tracker"
          note="Every open Kalshi NFL leg for games that haven't kicked off, with a stats chance next to Kalshi's price: player legs from this season's game logs, game legs from the sportsbook line. Combos stack the surest legs that beat their price. Picks only, no bets placed."
        >
          <Nfl />
        </Section>
      </div>
    </main>
  );
}
