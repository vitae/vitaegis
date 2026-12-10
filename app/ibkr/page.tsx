import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import Prompt from '../stocks/Prompt';
import { signedUsd, tone, usd } from '../stocks/format';
import styles from '../stocks/stocks.module.css';
import {
  costs,
  gates,
  limits,
  reuse,
  roadmap,
  sampleAccount as acct,
  sampleAgents,
  sampleCandidates,
  samplePositions,
  sampleScoreboard,
  services,
  sources,
  stocksLimits,
  tables,
  type Health,
  type Verdict,
} from './plan';

const DESCRIPTION =
  'Design and build plan for an options desk on Interactive Brokers: a HUD for a defined-risk calls-and-puts bot run from the Vitaegis VPS with Hermes, scored against the options market in Supabase, paper first.';

export const metadata: Metadata = {
  title: 'IBKR | VITAEGIS',
  description: DESCRIPTION,
  openGraph: { title: 'IBKR | VITAEGIS', description: DESCRIPTION, type: 'website' },
};

const WINDOWS = [
  'hud',
  'scan',
  'book',
  'agents',
  'truth',
  'stocks',
  'build',
  'data',
  'rules',
  'roadmap',
];

const HEALTH: Record<Health, { dot: string; text: string }> = {
  up: { dot: 'bg-vitae-green', text: 'text-vitae-green' },
  idle: { dot: 'bg-vitae-yellow', text: 'text-vitae-yellow' },
  down: { dot: 'bg-vitae-red', text: 'text-vitae-red' },
};

const VERDICT: Record<Verdict, string> = {
  ENTER: 'text-vitae-green',
  WATCH: 'text-vitae-yellow',
  SKIP: 'text-vitae-gray',
};

function Sample() {
  return (
    <span className="ml-2 border border-vitae-yellow/60 px-1.5 py-px align-middle text-[10px] font-bold tracking-wider text-vitae-yellow">
      SAMPLE
    </span>
  );
}

function Section({
  id,
  cmd,
  flags,
  label,
  group,
  children,
}: {
  id: string;
  cmd: string;
  flags?: string;
  label: string;
  group?: boolean;
  children: ReactNode;
}) {
  return (
    <section id={id} className={`${styles.section} ${group ? styles.group : ''}`}>
      <Prompt host="ibkr" cmd={cmd} flags={flags} label={label} />
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Scroll({ children }: { children: ReactNode }) {
  return <div className="-mx-3 overflow-x-auto px-3 sm:mx-0 sm:px-0">{children}</div>;
}

function Box({
  title,
  where,
  lines,
  accent = 'border-vitae-green/50',
}: {
  title: string;
  where: string;
  lines: string[];
  accent?: string;
}) {
  return (
    <div className={`border ${accent} bg-black p-3`}>
      <p className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-bold text-white">{title}</span>
        <span className="text-xs text-vitae-gray">{where}</span>
      </p>
      <ul className="mt-2 space-y-1 text-white/75">
        {lines.map((l) => (
          <li key={l}>
            <span className="text-vitae-green">› </span>
            {l}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Arrow({ label }: { label: string }) {
  return (
    <p className="py-1.5 pl-4 text-xs text-vitae-gray">
      <span className="text-vitae-green">│</span>
      <br />
      <span className="text-vitae-green">▼</span> {label}
    </p>
  );
}

export default function IbkrPage() {
  const won = acct.won / (acct.won + acct.lost);
  const pnl = acct.value - acct.start;

  return (
    <main
      className="nav-clear fixed inset-0 z-10 w-full overflow-y-auto overflow-x-hidden overscroll-contain bg-black text-left text-white"
      style={{ WebkitOverflowScrolling: 'touch', touchAction: 'pan-y' }}
    >
      <div className={`${styles.term} relative mx-auto max-w-5xl px-2 pb-32 pt-4 sm:px-6 sm:pt-8`}>
        <div className={styles.frame}>
          <nav className={styles.status} aria-label="Sections of this page">
            <Link href="/">[vitaegis]</Link>
            {WINDOWS.map((w, i) => (
              <a key={w} href={`#${w}`}>
                {i}:{w}
              </a>
            ))}
            <span className={styles.statusInfo}>design preview | not connected</span>
          </nav>

          <div className="px-3 sm:px-7">
            <header className="pb-8 pt-9">
              <p className="text-xs font-bold tracking-[0.2em] text-vitae-yellow">
                DESIGN PREVIEW · NO ACCOUNT CONNECTED · NO ORDERS
              </p>
              <h1
                className={`${styles.brand} mt-3 text-4xl font-semibold text-vitae-green sm:text-5xl`}
              >
                IBKR
              </h1>
              <p className="mt-4 max-w-[68ch] text-white/70">
                An options desk on Interactive Brokers: calls and puts on liquid US stocks and ETFs,
                bought and sold as defined-risk spreads, run from the Vitaegis VPS with Hermes,
                every quote, call and fill kept in Supabase. The top half is the HUD as it will
                look, drawn with sample numbers marked{' '}
                <span className="text-vitae-yellow">SAMPLE</span>. The bottom half is how to build
                it, what to buy, and the bar it has to clear before real money.
              </p>
            </header>

            {/* ─── HUD ─────────────────────────────────────────────────────── */}

            <Section
              id="hud"
              cmd="status"
              flags="--account paper"
              label="Account and system status"
              group
            >
              <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs">
                {services.map((s) => (
                  <span key={s.name} className="inline-flex items-center gap-1.5" title={s.note}>
                    <i className={`inline-block h-2 w-2 rounded-full ${HEALTH[s.health].dot}`} />
                    <span className="text-white">{s.name}</span>
                    <span className={HEALTH[s.health].text}>{s.note}</span>
                  </span>
                ))}
              </div>

              <div className="mt-6 grid gap-8 md:grid-cols-[1.1fr_1fr]">
                <div>
                  <p className="text-xs tracking-wider text-vitae-cyan">
                    PAPER ACCOUNT · IBKR PAPER
                    <Sample />
                  </p>
                  <p className={`${styles.equity} mt-2 !text-vitae-cyan`}>${usd(acct.value)}</p>
                  <p className={`mt-2 ${tone(pnl)}`}>
                    {signedUsd(pnl)} since ${acct.start.toLocaleString('en-US')} start
                  </p>
                  <div className="mt-4 flex items-center gap-2 text-xs">
                    <span className="border border-vitae-cyan px-2 py-0.5 font-bold text-vitae-cyan">
                      MODE: PAPER
                    </span>
                    <span className="border border-white/25 px-2 py-0.5 text-vitae-gray">
                      LIVE: OFF until the paper gate passes
                    </span>
                  </div>
                </div>
                <dl className={styles.facts}>
                  <div>
                    <dt>today</dt>
                    <dd className={tone(acct.today)}>{signedUsd(acct.today)}</dd>
                  </div>
                  <div>
                    <dt>this week</dt>
                    <dd className={tone(acct.week)}>{signedUsd(acct.week)}</dd>
                  </div>
                  <div>
                    <dt>won</dt>
                    <dd>
                      {Math.round(won * 100)}%{' '}
                      <span className="text-vitae-gray">
                        ({acct.won} of {acct.won + acct.lost})
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>biggest loss</dt>
                    <dd className="text-vitae-red">{signedUsd(acct.biggestLoss)}</dd>
                  </div>
                  <div>
                    <dt>worst drawdown</dt>
                    <dd className="text-vitae-red">{acct.drawdown}%</dd>
                  </div>
                  <div>
                    <dt>loss stop</dt>
                    <dd>
                      not hit <span className="text-vitae-gray">·</span>{' '}
                      <span className="whitespace-nowrap text-vitae-red">
                        {signedUsd(acct.dailyStop)}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>risk open</dt>
                    <dd>
                      ${acct.riskOpen} of ${acct.riskCap.toLocaleString('en-US')} cap
                    </dd>
                  </div>
                </dl>
              </div>
            </Section>

            <Section id="scan" cmd="scan" flags="--today" label="Today's candidates">
              <p className="mb-3 max-w-[70ch] text-white/70">
                Each candidate is priced twice: the odds the options market gives it, read from the
                spread&apos;s own prices, and the odds our model gives it after fees. Only an edge
                of 5 points or more, with no event before expiry, is entered.
                <Sample />
              </p>
              <div className="space-y-2 md:hidden">
                {sampleCandidates.map((c) => {
                  const edge = c.model - c.market;
                  return (
                    <div key={c.ticker} className="border border-white/15 p-3">
                      <p className="flex items-baseline justify-between gap-2">
                        <span className="font-bold text-white">{c.ticker}</span>
                        <span className={`font-bold ${VERDICT[c.verdict]}`}>{c.verdict}</span>
                      </p>
                      <p className="mt-0.5 text-white/70">{c.trend}</p>
                      <p className="mt-1">
                        {c.structure} <span className="text-vitae-gray">{c.expiry}</span> ·{' '}
                        {c.price}
                      </p>
                      <p className="mt-1 text-xs">
                        <span className="text-vitae-gray">market </span>
                        {c.market}%<span className="text-vitae-gray"> · model </span>
                        {c.model}%<span className="text-vitae-gray"> · edge </span>
                        <span className={edge >= 5 ? 'text-vitae-green' : 'text-vitae-gray'}>
                          {edge > 0 ? '+' : ''}
                          {edge}
                        </span>
                        <span className="text-vitae-gray"> · max loss </span>
                        <span className="text-vitae-red">${c.maxLoss}</span>
                      </p>
                      <p className="mt-1 text-xs text-vitae-gray">{c.why}</p>
                    </div>
                  );
                })}
              </div>
              <div className="hidden md:block">
                <Scroll>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th className="text-left">ticker</th>
                        <th className="text-left">trend</th>
                        <th className="text-left">trade</th>
                        <th className="text-right">price</th>
                        <th className="text-right">max loss</th>
                        <th className="text-right">market</th>
                        <th className="text-right">model</th>
                        <th className="text-right">edge</th>
                        <th className="text-left">call</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sampleCandidates.map((c) => {
                        const edge = c.model - c.market;
                        return (
                          <tr key={c.ticker}>
                            <th className="text-left font-bold">{c.ticker}</th>
                            <td className="text-white/70">{c.trend}</td>
                            <td>
                              {c.structure} <span className="text-vitae-gray">{c.expiry}</span>
                            </td>
                            <td className="text-right">{c.price}</td>
                            <td className="text-right text-vitae-red">${c.maxLoss}</td>
                            <td className="text-right">{c.market}%</td>
                            <td className="text-right">{c.model}%</td>
                            <td
                              className={`text-right ${edge >= 5 ? 'text-vitae-green' : 'text-vitae-gray'}`}
                            >
                              {edge > 0 ? '+' : ''}
                              {edge}
                            </td>
                            <td
                              className={`${styles.wrap} min-w-[170px] font-bold ${VERDICT[c.verdict]}`}
                            >
                              {c.verdict}
                              <span className="block text-xs font-normal text-vitae-gray">
                                {c.why}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </Scroll>
              </div>
            </Section>

            <Section id="book" cmd="positions" flags="--open" label="Open positions">
              <div className="space-y-2 md:hidden">
                {samplePositions.map((p) => (
                  <div key={p.structure} className="border border-vitae-cyan/40 p-3">
                    <p className="flex items-baseline justify-between gap-2">
                      <span className="font-bold text-vitae-cyan">{p.ticker}</span>
                      <span className={tone(p.pnl)}>{signedUsd(p.pnl)}</span>
                    </p>
                    <p className="mt-0.5">
                      {p.structure}{' '}
                      <span className="text-vitae-gray">
                        {p.opened} → {p.expiry}
                      </span>
                    </p>
                    <p className="mt-1 text-xs">
                      <span className="text-vitae-gray">credit </span>${p.credit}
                      <span className="text-vitae-gray"> · to close </span>${p.now}
                      <span className="text-vitae-gray"> · max loss </span>
                      <span className="text-vitae-red">${p.maxLoss}</span>
                      <span className="text-vitae-gray"> · Δ </span>
                      {p.delta.toFixed(2)}
                    </p>
                    <p className="mt-1 text-xs text-white/70">{p.exit}</p>
                  </div>
                ))}
              </div>
              <div className="hidden md:block">
                <Scroll>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th className="text-left">ticker</th>
                        <th className="text-left">spread</th>
                        <th className="text-right">credit</th>
                        <th className="text-right">to close</th>
                        <th className="text-right">P&amp;L</th>
                        <th className="text-right">max loss</th>
                        <th className="text-right">Δ short</th>
                        <th className="text-left">exit plan</th>
                      </tr>
                    </thead>
                    <tbody>
                      {samplePositions.map((p) => (
                        <tr key={p.structure}>
                          <th className="text-left font-bold text-vitae-cyan">{p.ticker}</th>
                          <td>
                            {p.structure}{' '}
                            <span className="text-vitae-gray">
                              {p.opened} → {p.expiry}
                            </span>
                          </td>
                          <td className="text-right">${p.credit}</td>
                          <td className="text-right">${p.now}</td>
                          <td className={`text-right ${tone(p.pnl)}`}>{signedUsd(p.pnl)}</td>
                          <td className="text-right text-vitae-red">${p.maxLoss}</td>
                          <td className="text-right">{p.delta.toFixed(2)}</td>
                          <td className={`${styles.wrap} min-w-[200px] text-white/70`}>{p.exit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Scroll>
              </div>
              <p className="mt-3 text-xs text-vitae-gray">
                Paper rows are cyan; real-money rows will be green. <Sample />
              </p>
            </Section>

            <Section id="agents" cmd="agents" flags="--last" label="TradingAgents and Hermes">
              <div className="grid gap-3 md:grid-cols-3">
                {sampleAgents.map((a) => (
                  <div key={a.who + a.on} className="border border-white/15 p-3">
                    <p className="text-xs text-vitae-gray">
                      {a.who} · {a.on}
                    </p>
                    <p className="mt-1 font-bold text-white">{a.says}</p>
                    <p className="mt-1 text-white/70">{a.detail}</p>
                  </div>
                ))}
              </div>
              <p className="mb-2 mt-6 text-white/70">
                Model against market: when the market said a trade wins X%, how often did it?
                <Sample />
              </p>
              <Scroll>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th className="text-left">bucket</th>
                      <th className="text-right">trades</th>
                      <th className="text-right">market said</th>
                      <th className="text-right">won</th>
                      <th className="text-right">beat it by</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sampleScoreboard.map((b) => (
                      <tr key={b.bucket}>
                        <th className="text-left">{b.bucket}</th>
                        <td className="text-right">{b.trades}</td>
                        <td className="text-right">{b.market}%</td>
                        <td className="text-right">{b.won}%</td>
                        <td className={`text-right ${tone(b.won - b.market)}`}>
                          {b.won - b.market > 0 ? '+' : ''}
                          {b.won - b.market} pts
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Scroll>
              <p className="mt-3 max-w-[70ch] text-xs text-vitae-gray">
                This table is the one that decides everything. A model that only matches the market
                makes nothing after fees, however high its win rate.
              </p>
            </Section>

            {/* ─── Plan ────────────────────────────────────────────────────── */}

            <Section id="truth" cmd="cat" flags="REALITY.md" label="What is realistic" group>
              <div className="max-w-[72ch] space-y-3 text-white/80">
                <p>
                  <span className="font-bold text-white">
                    Buying calls and puts loses more often than it wins.
                  </span>{' '}
                  Options are priced on the move the market expects, and on average they cost a
                  little more than the move that follows. A bought call needs the stock to move far
                  enough, fast enough, to beat that. Most do not.
                </p>
                <p>
                  <span className="font-bold text-white">
                    The side that wins often is the seller.
                  </span>{' '}
                  A credit spread in the trend&apos;s direction (sell a put under an uptrend, buy
                  one further down to cap the loss) wins 70-85% of the time. But each loss costs
                  three to five wins. That is the same shape as buying 90c favourites on Kalshi:
                  lots of small wins, rare big losses. Win rate alone says nothing; the edge does.
                </p>
                <p>
                  <span className="font-bold text-white">
                    Known trends are already in the price.
                  </span>{' '}
                  A trend you can see on a chart, millions of traders and market makers can see too,
                  and the option prices already carry it. On Kalshi, no signal we tested has beaten
                  the market&apos;s own price yet. Expect the same fight here, which is why the
                  model-against-market table above is the gate.
                </p>
                <p>
                  <span className="font-bold text-white">
                    LLM agents are a second opinion, not the signal.
                  </span>{' '}
                  TradingAgents and Hermes are good at reading news, filings and our own logs. They
                  cannot be backtested honestly (the model already knows what happened on past
                  dates), and an LLM can be confidently wrong. So a fixed, tested rule decides; the
                  agents can veto or flag, never place an order themselves.
                </p>
                <p>
                  <span className="font-bold text-vitae-green">What is realistic:</span> a small,
                  steady premium from defined-risk spreads on liquid ETFs and large stocks, with
                  every loss capped, red weeks included. &quot;A little every day&quot; as an
                  average, not every single day. And only if paper shows the model beating the
                  market.
                </p>
              </div>
            </Section>

            <Section
              id="stocks"
              cmd="analyze"
              flags="/stocks"
              label="What the /stocks page does and what carries over"
            >
              <div className="max-w-[72ch] space-y-3 text-white/80">
                <p>
                  <Link href="/stocks" className="text-vitae-green underline">
                    /stocks
                  </Link>{' '}
                  is a read-only paper desk. Two portfolios (ASTS alone, and a basket of AI stocks)
                  bought at the Nov 24 close, shown at $10,000, $5,000 or $1,000 and marked to
                  Nasdaq&apos;s last sale every 10 seconds while the market is open. Under them: 78
                  tickers ranked from 1 day to 5 years, a TradingView chart per position, and a
                  plays table pricing a put, a call or 100 shares for the next monthly expiry, with
                  how often each stock has moved far enough before.
                </p>
                <p className="text-white">Worth keeping, and where it goes here:</p>
              </div>
              <Scroll>
                <table className={`${styles.table} mt-2`}>
                  <thead>
                    <tr>
                      <th className="text-left">file</th>
                      <th className="text-left">what it does</th>
                      <th className="text-left">use on /ibkr</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reuse.map((r) => (
                      <tr key={r.file}>
                        <th className="text-left align-top font-bold">{r.file}</th>
                        <td className={`${styles.wrap} min-w-[220px] align-top text-white/70`}>
                          {r.keep}
                        </td>
                        <td className={`${styles.wrap} min-w-[220px] align-top`}>{r.use}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Scroll>
              <p className="mt-5 text-white">What it cannot do for a trading bot:</p>
              <ul className="mt-2 max-w-[72ch] space-y-1.5 text-white/75">
                {stocksLimits.map((l) => (
                  <li key={l}>
                    <span className="text-vitae-red">✕ </span>
                    {l}
                  </li>
                ))}
              </ul>
            </Section>

            <Section id="build" cmd="cat" flags="ARCHITECTURE.md" label="How the pieces connect">
              <div className="max-w-[640px]">
                <Box
                  title="Interactive Brokers"
                  where="exchange side"
                  accent="border-white/30"
                  lines={[
                    'Paper account first, live account after the gate',
                    'Options level 3 (spreads) on the live account',
                    'OPRA + US stock data, shared with paper',
                  ]}
                />
                <Arrow label="TWS API socket, localhost only (port 4002 paper, 4001 live)" />
                <Box
                  title="VPS"
                  where="your Lightsail box, or a 2 GB one beside it"
                  lines={[
                    'IB Gateway in Docker, IBC logs in and restarts it daily; you approve 2FA on IBKR Mobile once a week',
                    'collector: 1-min bars, chain snapshots every 5 min, account heartbeat every 10 s, batched',
                    'scan: trend reads + spread pricing + market odds vs model odds, every 15 min from 10:00 to 15:00 ET',
                    'executor (Python, ib_async): the only code that sends orders; checks every hard limit and the kill switch',
                    'TradingAgents (Claude as the LLM): bull/bear/risk review of each ENTER, can veto',
                    'Hermes: nightly review of the day, findings to the HUD, tune proposals through a replay gate',
                    'raw ticks stay on the VPS disk as daily Parquet files',
                  ]}
                />
                <Arrow label="batched inserts + Realtime Broadcast for live numbers" />
                <Box
                  title="Supabase"
                  where="same project as kalshiRust, ibkr_ tables"
                  lines={[
                    'everything the HUD shows and everything Hermes scores',
                    'row-level security: public read of HUD tables, writes only with the VPS service key',
                  ]}
                />
                <Arrow label="server-side reads, 3 s shared cache, Broadcast for the ticking numbers" />
                <Box
                  title="vitaegis.com/ibkr"
                  where="Vercel, this page"
                  lines={[
                    'read-only HUD: status, account, scan, positions, agents, scoreboard',
                    'no IBKR keys on Vercel, ever',
                  ]}
                />
              </div>

              <div className="mt-8 max-w-[72ch] space-y-3 text-white/80">
                <p className="text-white">Connecting to IBKR</p>
                <p>
                  Use the <span className="text-white">TWS API through IB Gateway</span>, not the
                  Client Portal web API: it is the one IBKR&apos;s own docs and every serious
                  library are built on, and it handles multi-leg option orders. The Python library{' '}
                  <span className="text-white">ib_async</span> (the maintained successor of
                  ib_insync) wraps it. The gateway restarts itself every day and IBKR forces a fresh
                  login each week; IBC types the password, and your phone approves the 2FA push on
                  Monday. If the gateway is down, the executor stops and the HUD shows it red.
                </p>
                <p>
                  The paper account gets delayed data unless market data sharing is turned on from
                  the live account, so the subscriptions go on the live account first. Historical
                  data is paced at about 60 requests per 10 minutes, so the collector keeps its own
                  history in Supabase instead of re-asking.
                </p>
                <p className="pt-2 text-white">Where Hermes, Claude and TradingAgents fit</p>
                <p>
                  The same split that works on Kalshi: a fixed rule trades, the agents study. Hermes
                  already reads the Kalshi HUD and proposes tunes that a replay gate accepts or
                  rejects; here it gets the same two commands,{' '}
                  <span className="text-white">findings</span> and{' '}
                  <span className="text-white">tune</span>, scoped to the scan&apos;s numbers (edge
                  bar, delta of the short strike, days to expiry) inside hard bounds. TradingAgents
                  runs on each ENTER with Claude as its model and writes its verdict to
                  ibkr_agent_runs; a SELL or HOLD vetoes the trade, a BUY never forces one. Claude
                  also builds and reviews the code, like the Kalshi bot.
                </p>
                <p className="pt-2 text-white">Lessons carried over from Kalshi</p>
                <p>
                  Per-second writes to Postgres ran the Supabase disk out on Dec 10. Here, ticks
                  stay on the VPS, Supabase gets one batch a minute, and the HUD&apos;s live numbers
                  ride Realtime Broadcast instead of polling the database.
                </p>
              </div>

              <p className="mb-2 mt-8 text-white">Supabase tables</p>
              <Scroll>
                <table className={styles.table}>
                  <tbody>
                    {tables.map((t) => (
                      <tr key={t.name}>
                        <th className="text-left align-top font-bold text-vitae-green">{t.name}</th>
                        <td className={`${styles.wrap} min-w-[260px] text-white/75`}>{t.holds}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Scroll>
            </Section>

            <Section id="data" cmd="sources" flags="--trusted" label="Trusted data sources">
              <p className="mb-3 max-w-[72ch] text-white/70">
                Primary sources first: the exchange feed through IBKR, the regulators, the Fed and
                the options exchange. Paid vendors only once a free source runs out and a test shows
                they add something. Prices as listed by each vendor in 2026; check before buying.
              </p>
              <div className="space-y-2">
                {(['core', 'add', 'later'] as const).map((role) => (
                  <div key={role}>
                    <p className="mt-4 text-xs tracking-wider text-vitae-gray">
                      {role === 'core'
                        ? 'DAY ONE'
                        : role === 'add'
                          ? 'ADD IN SHADOW MODE, FREE'
                          : 'ONLY IF A TEST SAYS SO, PAID'}
                    </p>
                    <div className="mt-2 grid gap-2 md:grid-cols-2">
                      {sources
                        .filter((s) => s.role === role)
                        .map((s) => (
                          <div key={s.name} className="border border-white/15 p-3">
                            <p className="font-bold text-white">{s.name}</p>
                            <p className="mt-1 text-white/70">{s.gives}</p>
                            <p className="mt-1 text-xs text-vitae-green">{s.cost}</p>
                          </div>
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            </Section>

            <Section
              id="rules"
              cmd="cat"
              flags="LIMITS.md"
              label="Hard limits and the road to real money"
            >
              <ul className="max-w-[72ch] space-y-1.5 text-white/80">
                {limits.map((l) => (
                  <li key={l}>
                    <span className="text-vitae-green">› </span>
                    {l}
                  </li>
                ))}
              </ul>
              <p className="mb-2 mt-8 text-white">
                Gates. Each one has to pass before the next starts.
              </p>
              <div className="grid gap-2 md:grid-cols-2">
                {gates.map((g, i) => (
                  <div
                    key={g.step}
                    className={`border p-3 ${i < 2 ? 'border-vitae-cyan/50' : 'border-vitae-green/50'}`}
                  >
                    <p className={`font-bold ${i < 2 ? 'text-vitae-cyan' : 'text-vitae-green'}`}>
                      {i + 1}. {g.step}
                    </p>
                    <p className="mt-1 text-white/75">{g.bar}</p>
                    <p className="mt-1 text-white">
                      <span className="text-vitae-gray">pass: </span>
                      {g.pass}
                    </p>
                  </div>
                ))}
              </div>
            </Section>

            <Section
              id="roadmap"
              cmd="roadmap"
              flags="--from-today"
              label="Roadmap and running costs"
            >
              <Scroll>
                <table className={styles.table}>
                  <tbody>
                    {roadmap.map((r) => (
                      <tr key={r.when}>
                        <th className="text-left align-top font-bold text-vitae-green">{r.when}</th>
                        <td className={`${styles.wrap} min-w-[260px] text-white/80`}>{r.what}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Scroll>
              <p className="mb-2 mt-8 text-white">Running costs, about</p>
              <dl className={`${styles.facts} max-w-[640px]`}>
                {costs.map((c) => (
                  <div key={c.item}>
                    <dt>{c.item}</dt>
                    <dd className="max-w-[45%] text-white">{c.monthly}</dd>
                  </div>
                ))}
              </dl>
            </Section>

            <footer className={`${styles.section} text-xs leading-relaxed text-vitae-gray`}>
              <p className="max-w-[76ch]">
                Not investment advice. Options can lose their whole cost, and a spread can lose its
                full width less the credit. Nothing on this page is connected to a brokerage
                account; every number marked SAMPLE is made up to show the layout. IBKR, Cboe, FRED,
                SEC EDGAR, FINRA, CFTC, ThetaData, ORATS, Massive, Unusual Whales and Tauric
                Research are named as data sources only.
              </p>
              <p className="mt-6 text-sm text-white" aria-hidden>
                <span className="text-vitae-green">vitae@ibkr:~$</span>
                <span className={styles.cursor} />
              </p>
            </footer>
          </div>
        </div>
      </div>
    </main>
  );
}
