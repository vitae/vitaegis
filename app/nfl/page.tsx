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
          id="nfl"
          index="01"
          title="NFL picks: legs, combos and the tracker"
          note="Every open Kalshi NFL leg for games that haven't kicked off, with a stats chance next to Kalshi's price: player legs from this season's game logs, game legs from the sportsbook line. Combos stack the surest legs that beat their price. Picks only, no bets placed."
        >
          <Nfl />
        </Section>
      </div>
    </main>
  );
}
