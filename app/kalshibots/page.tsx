import type { Metadata } from 'next';
import Link from 'next/link';

const title = 'Kalshi Bots · Schematic | VITAEGIS';
const description =
  'Planned layout for running several trading bots on one server with one Kalshi account: one key, one shared risk guard, and a separate folder for each bot.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/kalshibots' },
  openGraph: { title, description, type: 'website' },
};

const BOTS = [
  { name: 'BTC 15-minute', mode: 'Live', runs: 'Fitted, Forecast and Chart rules' },
  { name: 'BTC 15-minute', mode: 'Paper', runs: 'Learn and Analog rules' },
  { name: 'BTC hourly', mode: 'Paper', runs: 'New market test' },
];

const TREE: [string, string][] = [
  ['kalshi/', ''],
  ['├─ bin/', 'One shared program'],
  ['├─ secrets/', 'The one key, never in GitHub'],
  ['├─ shared/', 'Risk limits for every bot'],
  ['└─ bots/', ''],
  ['   ├─ btc15m-live/', 'Settings, data, logs'],
  ['   ├─ btc15m-paper/', 'Settings, data, logs'],
  ['   └─ btc-hourly-paper/', 'Settings, data, logs'],
];

const RULES: [string, string][] = [
  ['One account, one key', 'Every bot trades the same Kalshi account. Settings point to the key and never contain it.'],
  ['One live bot per market', 'Two live copies in the same market can double a bet without knowing it.'],
  ['Limits cover all bots', 'The exposure cap and daily loss stop count every live bot together.'],
  ['Tagged orders', 'Each bot puts its own prefix on order IDs, so every trade can be traced.'],
  ['Separate services', 'One bot can crash and restart while the others keep running.'],
  ['Paper first', 'A new market goes live only after its paper results hold up.'],
];

const CARD = 'rounded-lg border border-vitae-green/50 bg-black p-4';
const H2 = 'text-2xl font-bold text-vitae-green';

function Wire() {
  return <div className="mx-auto h-8 w-px bg-vitae-green" aria-hidden />;
}

export default function KalshiBotsPage() {
  return (
    <main className="nav-clear fixed inset-0 z-10 w-full overflow-y-auto overflow-x-hidden overscroll-contain bg-black text-left text-white">
      <div className="mx-auto flex max-w-4xl flex-col gap-12 px-4 pb-32 pt-10 sm:px-6">
        <header>
          <Link href="/" className="text-white hover:text-vitae-green">
            ← Vitaegis
          </Link>
          <h1 className="mt-8 text-4xl font-bold text-vitae-green sm:text-6xl">Kalshi Bots</h1>
          <p className="mt-4 max-w-2xl text-lg">
            Several bots, one server, one Kalshi account. This is the planned layout, not a live status page.
          </p>
        </header>

        <section aria-labelledby="schematic">
          <h2 id="schematic" className={H2}>
            Schematic
          </h2>
          <div className="mt-6">
            <div className={`${CARD} mx-auto max-w-sm text-center`}>
              <h3 className="text-lg font-bold">Kalshi account</h3>
              <p>One balance, one rate limit</p>
            </div>
            <Wire />
            <div className="rounded-xl border-2 border-vitae-green p-4 sm:p-6">
              <p className="mb-4 text-center font-bold text-vitae-green">One server</p>
              <div className={`${CARD} mx-auto max-w-sm text-center`}>
                <h3 className="text-lg font-bold">API key</h3>
                <p>Stored once, signs every request</p>
              </div>
              <Wire />
              <div className={`${CARD} mx-auto max-w-sm text-center`}>
                <h3 className="text-lg font-bold">Shared risk guard</h3>
                <p>Exposure cap and daily loss stop</p>
                <p className="mt-2 text-vitae-green">Still to build: covering all bots at once</p>
              </div>
              <Wire />
              <ul className="grid gap-4 sm:grid-cols-3">
                {BOTS.map((b) => (
                  <li key={b.name + b.mode} className={CARD}>
                    <h3 className="text-lg font-bold">{b.name}</h3>
                    <p className="font-bold text-vitae-green">{b.mode}</p>
                    <p className="mt-2">{b.runs}</p>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section aria-labelledby="folders">
          <h2 id="folders" className={H2}>
            Folders
          </h2>
          <p className="mt-2">Example names only.</p>
          <ul className={`${CARD} mt-4`}>
            {TREE.map(([path, note]) => (
              <li key={path} className="flex flex-col py-1 sm:flex-row sm:gap-6">
                <code className="whitespace-pre text-vitae-green sm:w-64">{path}</code>
                {note && <span className="pl-12 sm:pl-0">{note}</span>}
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="rules">
          <h2 id="rules" className={H2}>
            Rules
          </h2>
          <dl className="mt-4 grid gap-6 sm:grid-cols-2">
            {RULES.map(([name, text]) => (
              <div key={name}>
                <dt className="text-lg font-bold">{name}</dt>
                <dd className="mt-1">{text}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </main>
  );
}
