import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import Prompt from '../../stocks/Prompt';
import styles from '../../stocks/stocks.module.css';
import { EXAMPLES, spreadsFor, walkPrices } from '@/lib/ibkr-whitepaper';
import Payoff from './Payoff';

const DESCRIPTION =
  'How the Vitaegis IBKR options bot works: an LLM research layer that only proposes, a deterministic Rust engine that checks, sizes and works every order, defined-risk calls and puts on a paper account, and the gates before any real money.';

export const metadata: Metadata = {
  title: 'IBKR White Paper | VITAEGIS',
  description: DESCRIPTION,
  openGraph: { title: 'IBKR White Paper | VITAEGIS', description: DESCRIPTION, type: 'article' },
};

const SECTIONS = [
  'summary',
  'architecture',
  'trades',
  'riskgate',
  'sizing',
  'orders',
  'data',
  'drawdown',
  'exits',
  'learning',
  'limits',
  'roadmap',
];

const GATE: Array<{ check: string; rule: string; entryOnly?: boolean }> = [
  {
    check: 'kill switch',
    rule: 'A KILL file on the server stops every new entry. Closes still go through.',
    entryOnly: true,
  },
  {
    check: 'duplicate key',
    rule: 'Every intent carries an idempotency key, sent to IBKR as the client order id. Keys survive restarts.',
  },
  {
    check: 'shape',
    rule: 'Legs must really be the vertical, condor, butterfly or long option they claim. Never more short calls than long calls, or short puts than long puts.',
  },
  { check: 'allowlist', rule: 'SPY, QQQ, IWM, IBIT and a short list of mega-caps only.' },
  {
    check: 'staleness',
    rule: 'Portfolio over 30 s old, or spot or any leg quote over 10 s old: rejected.',
  },
  {
    check: 'quotes',
    rule: 'Every leg needs the engine’s own live quote. Prices in the proposal are ignored.',
  },
  {
    check: 'limit in market',
    rule: 'The limit must sit between the mid and the natural price. Never worse than crossing the spread.',
  },
  {
    check: 'real close',
    rule: 'An order marked closing must shrink a position the account already holds, or it is refused.',
  },
  {
    check: 'weekly lock',
    rule: '−5% for the week: flatten, lock, and wait for a person.',
    entryOnly: true,
  },
  {
    check: 'daily halt',
    rule: '−2.5% today, realized plus unrealized: no new entries until tomorrow.',
    entryOnly: true,
  },
  { check: 'event calendar', rule: 'No calendar loaded means no entries at all.', entryOnly: true },
  { check: 'events', rule: 'Earnings, FOMC or CPI before expiry: blocked.', entryOnly: true },
  {
    check: 'days to expiry',
    rule: 'At least 25 days at entry, so the 21-day exit never fires at once.',
    entryOnly: true,
  },
  {
    check: 'leg liquidity',
    rule: 'Each leg under 5% bid-ask (or 5¢), open interest 500+, and a real bid on every short leg.',
    entryOnly: true,
  },
  {
    check: 'spread liquidity',
    rule: 'All legs together under 10% of the spread’s mid.',
    entryOnly: true,
  },
  {
    check: 'volatility',
    rule: 'Credit spreads only when implied vol is above realized (and IV rank 30+ once known).',
    entryOnly: true,
  },
  {
    check: 'risk per trade',
    rule: 'Max loss is computed from the strikes. 1% of allocated capital, never more than 2%.',
    entryOnly: true,
  },
  {
    check: 'greeks',
    rule: 'Net delta, gamma and vega caps. Sizes down one spread at a time before refusing.',
    entryOnly: true,
  },
];

function Section({
  id,
  cmd,
  flags,
  label,
  children,
}: {
  id: string;
  cmd: string;
  flags?: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={styles.section}>
      <Prompt host="ibkr" cmd={cmd} flags={flags} label={label} />
      <div className="mt-4 max-w-[78ch] space-y-4 text-white/80">{children}</div>
    </section>
  );
}

function Node({
  x,
  y,
  w,
  h,
  title,
  lines,
  color,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  lines: string[];
  color: string;
}) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} fill="#000" stroke={color} strokeWidth={1.2} />
      <text x={x + 8} y={y + 16} fill={color} fontSize={11} fontWeight={700}>
        {title}
      </text>
      {lines.map((l, i) => (
        <text key={l} x={x + 8} y={y + 31 + i * 13} fill="rgba(255,255,255,0.75)" fontSize={9.5}>
          {l}
        </text>
      ))}
    </g>
  );
}

function Arrow({
  d,
  label,
  lx,
  ly,
  color = '#00ff00',
}: {
  d: string;
  label?: string;
  lx?: number;
  ly?: number;
  color?: string;
}) {
  return (
    <g>
      <path d={d} fill="none" stroke={color} strokeWidth={1.2} markerEnd="url(#arrow)" />
      {label && (
        <text x={lx} y={ly} fill="#808080" fontSize={9} textAnchor="middle">
          {label}
        </text>
      )}
    </g>
  );
}

function Architecture() {
  return (
    <svg
      viewBox="0 0 760 430"
      className="w-full"
      role="img"
      aria-label="How the parts of the bot connect"
    >
      <defs>
        <marker
          id="arrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0,0 L10,5 L0,10 z" fill="#00ff00" />
        </marker>
      </defs>
      <text x={10} y={14} fill="#ffff00" fontSize={10} fontWeight={700}>
        COLD PATH · LLM · PROPOSES ONLY
      </text>
      <Node
        x={10}
        y={24}
        w={230}
        h={86}
        title="Research layer (Claude)"
        color="#ffff00"
        lines={[
          'stock + crypto research, regime reads',
          'rule cards from trading literature',
          'writes OrderIntent rows, nothing else',
        ]}
      />
      <Node
        x={265}
        y={24}
        w={230}
        h={86}
        title="IBKR MCP (read-only)"
        color="#ffff00"
        lines={[
          'positions, exposures, option data',
          'implied vol checks',
          'Review & Approve drafts only',
        ]}
      />
      <Node
        x={520}
        y={24}
        w={230}
        h={86}
        title="Kalshi bot feeds"
        color="#ffff00"
        lines={['Coinbase / Kraken BTC prices', 'Deribit DVOL bitcoin vol', 'crypto lead for IBIT']}
      />
      <Arrow d="M380,110 L380,128 L125,128 L125,146" />
      <Arrow d="M635,110 L635,128 L135,128" />
      <Arrow d="M125,110 L125,146" label="" />
      <Node
        x={10}
        y={150}
        w={230}
        h={58}
        title="ibkr_intents"
        color="#00ffff"
        lines={['append-only table in Supabase', 'idempotency key on every row']}
      />
      <Arrow d="M240,179 L278,179" label="poll 15 s" lx={259} ly={172} />

      <text x={282} y={144} fill="#00ff00" fontSize={10} fontWeight={700}>
        HOT PATH · RUST / TOKIO · DETERMINISTIC
      </text>
      <rect
        x={280}
        y={150}
        width={470}
        height={180}
        fill="none"
        stroke="rgba(0,255,0,0.35)"
        strokeDasharray="4 4"
      />
      <Node
        x={292}
        y={162}
        w={140}
        h={72}
        title="Market data"
        color="#00ff00"
        lines={['WebSocket stream', '±8 strikes around spot', '≤ 80 of 100 lines']}
      />
      <Node
        x={448}
        y={162}
        w={140}
        h={72}
        title="RiskGate"
        color="#00ff00"
        lines={['18 checks in order', 'computes max loss', 'sizes or rejects']}
      />
      <Node
        x={604}
        y={162}
        w={134}
        h={72}
        title="Walk the book"
        color="#00ff00"
        lines={['LMT at mid', 'step toward limit', 'cancel if unfilled']}
      />
      <Arrow d="M432,198 L446,198" />
      <Arrow d="M588,198 L602,198" />
      <Node
        x={292}
        y={248}
        w={210}
        h={70}
        title="Exits"
        color="#00ff00"
        lines={[
          'short leg near money ≤ 21 DTE',
          'weekly −5%: flatten + lock',
          'closes pass the gate too',
        ]}
      />
      <Node
        x={520}
        y={248}
        w={218}
        h={70}
        title="Pacing"
        color="#00ff00"
        lines={['5 req/s (IBKR cap 10)', 'heartbeat, resubscribe 9 min', 'reconnect with backoff']}
      />

      <Node
        x={520}
        y={352}
        w={230}
        h={66}
        title="IBKR paper account"
        color="#00ffff"
        lines={[
          'Client Portal Gateway',
          'refuses any non-paper account',
          'no live mode in the code',
        ]}
      />
      <Arrow d="M671,234 L671,350" label="orders" lx={700} ly={300} />
      <Node
        x={10}
        y={352}
        w={230}
        h={66}
        title="ibkr_events"
        color="#00ffff"
        lines={[
          'append-only: every decision,',
          'rejection, order, fill, heartbeat',
          'update/delete refused by trigger',
        ]}
      />
      <Arrow d="M300,330 L300,385 L242,385" label="every step logged" lx={300} ly={346} />
      <Node
        x={265}
        y={352}
        w={230}
        h={66}
        title="vitaegis.com/ibkr"
        color="#ff00ff"
        lines={['HUD reads the log', 'no buttons, no orders', 'this white paper explains it']}
      />
      <Arrow d="M240,404 L262,404" />
    </svg>
  );
}

function DataWindow() {
  const strikes = Array.from({ length: 31 }, (_, i) => 595 + i);
  const spot = 610.4;
  const inWindow = (k: number) => k >= 603 && k <= 618;
  return (
    <svg
      viewBox="0 0 760 130"
      className="w-full"
      role="img"
      aria-label="Strikes streamed around spot"
    >
      {strikes.map((k, i) => {
        const x = 20 + i * 23.5;
        return (
          <g key={k}>
            <rect
              x={x}
              y={40}
              width={18}
              height={34}
              fill={inWindow(k) ? 'rgba(0,255,0,0.35)' : 'rgba(255,255,255,0.06)'}
              stroke={inWindow(k) ? '#00ff00' : 'rgba(255,255,255,0.15)'}
            />
            {k % 5 === 0 && (
              <text x={x + 9} y={90} fill="#808080" fontSize={9} textAnchor="middle">
                {k}
              </text>
            )}
          </g>
        );
      })}
      <line
        x1={20 + (spot - 595) * 23.5 + 9}
        x2={20 + (spot - 595) * 23.5 + 9}
        y1={28}
        y2={80}
        stroke="#00ffff"
        strokeWidth={1.5}
      />
      <text
        x={20 + (spot - 595) * 23.5 + 9}
        y={22}
        fill="#00ffff"
        fontSize={10}
        textAnchor="middle"
      >
        spot 610.40
      </text>
      <text x={20} y={115} fill="rgba(255,255,255,0.7)" fontSize={10}>
        Green: 8 strikes each side, calls and puts, streamed. Grey: unsubscribed. As spot moves, the
        window slides and stale contracts are dropped.
      </text>
    </svg>
  );
}

function Ladder() {
  const rows = [
    { at: '0%', what: 'normal: entries allowed inside every other limit', color: '#00ff00' },
    { at: '−1%', what: 'one full-size losing trade (max loss per trade)', color: '#ffff00' },
    {
      at: '−2.5% day',
      what: 'daily halt: no new entries until tomorrow; exits still work',
      color: '#ff8000',
    },
    {
      at: '−5% week',
      what: 'flatten every position, lock the engine, a person must review',
      color: '#ff0000',
    },
  ];
  return (
    <svg viewBox="0 0 760 170" className="w-full" role="img" aria-label="Drawdown limits">
      {rows.map((r, i) => (
        <g key={r.at}>
          <rect
            x={20}
            y={10 + i * 38}
            width={150 + i * 60}
            height={28}
            fill="none"
            stroke={r.color}
          />
          <rect x={20} y={10 + i * 38} width={6} height={28} fill={r.color} />
          <text x={34} y={28 + i * 38} fill={r.color} fontSize={11} fontWeight={700}>
            {r.at}
          </text>
          <text x={190 + i * 60} y={28 + i * 38} fill="rgba(255,255,255,0.8)" fontSize={10.5}>
            {r.what}
          </text>
        </g>
      ))}
    </svg>
  );
}

function Walk() {
  const prices = walkPrices(-1.505, -1.47, -1.48, 4);
  const lo = -1.51;
  const hi = -1.46;
  const x = (p: number) => 40 + ((p - lo) / (hi - lo)) * 680;
  return (
    <svg viewBox="0 0 760 120" className="w-full" role="img" aria-label="Walking a limit order">
      <line x1={40} x2={720} y1={60} y2={60} stroke="rgba(255,255,255,0.3)" />
      {[
        { p: -1.505, t: 'mid 1.505 cr', c: '#00ffff', up: true },
        { p: -1.48, t: 'approved limit 1.48', c: '#ffff00', up: true },
        { p: -1.47, t: 'natural 1.47', c: '#ff0000', up: true },
      ].map((m) => (
        <g key={m.t}>
          <line x1={x(m.p)} x2={x(m.p)} y1={40} y2={80} stroke={m.c} />
          <text x={x(m.p)} y={32} fill={m.c} fontSize={10} textAnchor="middle">
            {m.t}
          </text>
        </g>
      ))}
      {prices.map((p, i) => (
        <g key={p}>
          <circle cx={x(p)} cy={60} r={5} fill="#00ff00" />
          <text x={x(p)} y={98} fill="#00ff00" fontSize={10} textAnchor="middle">
            {`${i + 1}: ${Math.abs(p).toFixed(2)}`}
          </text>
        </g>
      ))}
      <text x={40} y={115} fill="#808080" fontSize={9.5}>
        Each step waits 20 s for a fill, then replaces the order one step worse. After the last step
        it cancels. It never crosses to natural.
      </text>
    </svg>
  );
}

function Exits() {
  return (
    <svg viewBox="0 0 760 110" className="w-full" role="img" aria-label="Exit timeline">
      <line x1={30} x2={730} y1={50} y2={50} stroke="rgba(255,255,255,0.35)" />
      {[
        { d: 45, t: '45 DTE', c: '#808080' },
        { d: 25, t: 'last entry 25', c: '#00ff00' },
        { d: 21, t: 'close / roll 21', c: '#ff8000' },
        { d: 0, t: 'expiry', c: '#ff0000' },
      ].map((m) => {
        const x = 30 + ((45 - m.d) / 45) * 700;
        return (
          <g key={m.t}>
            <line x1={x} x2={x} y1={38} y2={62} stroke={m.c} strokeWidth={2} />
            <text x={x} y={30} fill={m.c} fontSize={10} textAnchor="middle">
              {m.t}
            </text>
          </g>
        );
      })}
      <rect
        x={30 + (24 / 45) * 700}
        y={66}
        width={(21 / 45) * 700}
        height={10}
        fill="rgba(255,128,0,0.25)"
      />
      <text x={30 + (24 / 45) * 700} y={96} fill="rgba(255,255,255,0.75)" fontSize={10}>
        Inside 21 days, a short leg within 3% of spot is closed with the rest of its spread: gamma
        and assignment risk grow fastest here.
      </text>
    </svg>
  );
}

function Learning() {
  const steps = [
    'propose',
    'judge',
    'trade or skip',
    'grade at expiry',
    'score vs market odds',
    'one rule change, in SHADOW',
  ];
  const cx = 380;
  const cy = 120;
  const r = 90;
  return (
    <svg viewBox="0 0 760 250" className="w-full" role="img" aria-label="Learning loop">
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="rgba(0,255,0,0.3)" strokeDasharray="4 4" />
      {steps.map((s, i) => {
        const a = (i / steps.length) * Math.PI * 2 - Math.PI / 2;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        const right = Math.cos(a) >= 0;
        return (
          <g key={s}>
            <circle cx={x} cy={y} r={6} fill="#00ff00" />
            <text
              x={x + (right ? 12 : -12)}
              y={y + 4}
              fill="rgba(255,255,255,0.85)"
              fontSize={11}
              textAnchor={right ? 'start' : 'end'}
            >
              {i + 1}. {s}
            </text>
          </g>
        );
      })}
      <text x={cx} y={cy - 4} fill="#00ff00" fontSize={11} textAnchor="middle" fontWeight={700}>
        every call
      </text>
      <text x={cx} y={cy + 12} fill="#00ff00" fontSize={11} textAnchor="middle" fontWeight={700}>
        is graded
      </text>
      <text x={20} y={240} fill="#808080" fontSize={9.5}>
        A change goes to paper only after it beats the current rules on enough graded calls.
        Rejected ideas stay on the HUD as failed.
      </text>
    </svg>
  );
}

export default function WhitepaperPage() {
  const bullPut = EXAMPLES[0];
  return (
    <main
      className="nav-clear fixed inset-0 z-10 w-full overflow-y-auto overflow-x-hidden overscroll-contain bg-black text-left text-white"
      style={{ WebkitOverflowScrolling: 'touch', touchAction: 'pan-y' }}
    >
      <div className={`${styles.term} relative mx-auto max-w-5xl px-2 pb-32 pt-4 sm:px-6 sm:pt-8`}>
        <div className={styles.frame}>
          <nav className={styles.status} aria-label="Sections of this page">
            <Link href="/ibkr">[ibkr hud]</Link>
            {SECTIONS.map((w, i) => (
              <a key={w} href={`#${w}`}>
                {i}:{w}
              </a>
            ))}
            <span className={styles.statusInfo}>white paper | Dec 2026</span>
          </nav>

          <div className="px-3 sm:px-7">
            <header className="pb-8 pt-9">
              <p className="text-xs font-bold tracking-[0.2em] text-vitae-yellow">
                WHITE PAPER · PAPER TRADING ONLY · NOT INVESTMENT ADVICE
              </p>
              <h1
                className={`${styles.brand} mt-3 text-4xl font-semibold text-vitae-green sm:text-5xl`}
              >
                IBKR options bot
              </h1>
              <p className="mt-4 max-w-[68ch] text-white/70">
                What the Vitaegis options bot does, how it decides, and what stops it. A language
                model researches and proposes. A deterministic Rust engine checks, sizes and works
                every order on an Interactive Brokers paper account. Every number on this page is
                computed with the same math as the engine.
              </p>
            </header>

            <Section id="summary" cmd="cat" flags="SUMMARY" label="Summary">
              <p>
                <span className="text-white">Goal:</span> the best return for the risk taken,
                compounding over time, with the worst days capped in advance. Not &ldquo;zero
                losses&rdquo;: credit spreads win often and lose more when they lose; debit spreads
                lose often and win more when they win. What the bot controls is the size of every
                loss.
              </p>
              <p>
                <span className="text-white">Rule one:</span> every trade has a known maximum loss
                before it is placed. No naked options, no martingale, no market orders.
              </p>
              <p>
                <span className="text-white">Rule two:</span> the model never touches an order. It
                writes a proposal. Code that cannot be talked out of its limits decides.
              </p>
            </Section>

            <Section id="architecture" cmd="tree" flags="--system" label="Architecture">
              <Architecture />
              <p>
                The research layer is slow and creative; the engine is fast and strict. Raw ticks
                never pass through the model. If the model is wrong, hallucinates a price or
                proposes something unsafe, the engine rejects it and logs why.
              </p>
            </Section>

            <Section id="trades" cmd="payoff" flags="--at-expiry" label="What it trades">
              <p>
                Four defined-risk shapes on liquid ETFs and stocks, 25 to 45 days out. The shaded
                area is profit (green) or loss (red) at expiry, per one spread.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                {EXAMPLES.map((e) => (
                  <Payoff key={e.id} e={e} />
                ))}
              </div>
              <p>
                <span className="text-white">Debit or credit?</span> When implied volatility is rich
                against what the stock is actually doing, options are expensive, so the bot sells
                defined-risk premium. When it is cheap, it buys. When it is neither, it waits.
              </p>
            </Section>

            <Section id="riskgate" cmd="riskgate" flags="--explain" label="The RiskGate">
              <p>
                Every proposal runs these checks in this order. The first failure rejects it and the
                reason is logged. Checks marked “entry” do not block a genuine close, so the bot can
                always reduce risk.
              </p>
              <ol className="space-y-2">
                {GATE.map((g, i) => (
                  <li key={g.check} className="grid grid-cols-[2.2rem_9.5rem_1fr] gap-2">
                    <span className="text-vitae-gray">{String(i + 1).padStart(2, '0')}</span>
                    <span className="text-vitae-green">
                      {g.check}
                      {g.entryOnly && (
                        <span className="ml-1 text-[10px] text-vitae-gray">entry</span>
                      )}
                    </span>
                    <span>{g.rule}</span>
                  </li>
                ))}
              </ol>
            </Section>

            <Section id="sizing" cmd="size" flags="--example" label="Sizing, worked">
              <div className="-mx-3 overflow-x-auto px-3 sm:mx-0 sm:px-0">
                <table className={styles.table}>
                  <tbody>
                    <tr>
                      <td>allocated capital</td>
                      <td>$50,000</td>
                    </tr>
                    <tr>
                      <td>risk per trade (1%)</td>
                      <td>$500</td>
                    </tr>
                    <tr>
                      <td>bull put 600/595 at 1.50 credit</td>
                      <td>max loss (5.00 − 1.50) × 100 = $350</td>
                    </tr>
                    <tr>
                      <td>spreads that fit</td>
                      <td>{spreadsFor(50_000, 0.01, 350)} (a second would risk $700)</td>
                    </tr>
                    <tr>
                      <td>greeks check</td>
                      <td>
                        +8 delta a spread; sized down further if the portfolio cap would break
                      </td>
                    </tr>
                    <tr>
                      <td>at 2% ($1,000)</td>
                      <td>{spreadsFor(50_000, 0.02, 350)} spreads, $700 at risk</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p>
                The proposal&apos;s own size is only an upper bound. The engine computes{' '}
                {bullPut.name.toLowerCase()} max loss from the strikes and the limit price, not from
                anything the model claims.
              </p>
            </Section>

            <Section id="orders" cmd="walk" flags="--limit-only" label="How orders are worked">
              <Walk />
              <p>
                Options spreads are wide. Crossing them on every trade is a guaranteed loss. The
                engine starts at the mid and gives up a cent at a time, only as far as the RiskGate
                approved.
              </p>
            </Section>

            <Section id="data" cmd="stream" flags="--window 8" label="Market data">
              <DataWindow />
              <p>
                IBKR allows 100 simultaneous market data lines and 10 requests a second. The engine
                budgets 80 lines and 5 requests, re-subscribes every 9 minutes ahead of IBKR&apos;s
                15-minute timeout, and reconnects on its own. A{' '}
                <code className="text-vitae-cyan">MarketDataProvider</code> trait lets it move to a
                dedicated OPRA feed later without touching the RiskGate.
              </p>
            </Section>

            <Section id="drawdown" cmd="limits" flags="--drawdown" label="Drawdown limits">
              <Ladder />
            </Section>

            <Section id="exits" cmd="exits" flags="--dte" label="Exits">
              <Exits />
            </Section>

            <Section id="learning" cmd="learn" flags="--loop" label="How it learns">
              <Learning />
              <p>
                Learning here means measuring. Every call the bot judges, taken or not, is scored at
                expiry against the odds the options market gave. If the bot&apos;s 70% calls do not
                win about 70% of the time, it is not calibrated, and the HUD will say so.
              </p>
            </Section>

            <Section id="limits" cmd="cat" flags="KNOWN_LIMITS" label="What is not proven">
              <ul className="list-disc space-y-2 pl-5">
                <li>
                  No backtest on option history yet. Nothing here shows an edge yet; that is what
                  the next phases test.
                </li>
                <li>
                  The engine has only run against test doubles. Its IBKR fields get checked on the
                  first paper session.
                </li>
                <li>
                  IBKR&apos;s autonomous AI Partition only allows live, non-margin accounts and bars
                  margin-based option strategies such as credit spreads, so this bot trades through
                  the Client Portal API, and IBKR MCP stays read-only.
                </li>
                <li>
                  IV rank needs a year of stored implied vol; until then, credit entries use implied
                  vs realized only.
                </li>
              </ul>
            </Section>

            <Section id="roadmap" cmd="cat" flags="ROADMAP" label="Roadmap">
              <ol className="space-y-2">
                {[
                  ['✓', 'design and Rust engine with a test for every rejection'],
                  ['▶', 'backtest with fees and slippage, walk-forward out of sample'],
                  ['○', 'connect the paper account; SHADOW for 4 weeks'],
                  ['○', 'PAPER: 100+ trades over 6+ weeks, positive after fees'],
                  ['○', 'real money: only the owner, by hand, in code'],
                ].map(([m, t]) => (
                  <li key={t}>
                    <span
                      className={
                        m === '✓'
                          ? 'text-vitae-green'
                          : m === '▶'
                            ? 'text-vitae-yellow'
                            : 'text-vitae-gray'
                      }
                    >
                      {m}
                    </span>{' '}
                    {t}
                  </li>
                ))}
              </ol>
              <p>
                Live status:{' '}
                <Link href="/ibkr" className="text-vitae-green underline">
                  vitaegis.com/ibkr
                </Link>
              </p>
            </Section>
          </div>
        </div>
      </div>
    </main>
  );
}
