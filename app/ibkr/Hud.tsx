'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import Prompt from '../stocks/Prompt';
import TvChart from '../stocks/TvChart';
import { signedUsd, tone, usd } from '../stocks/format';
import styles from '../stocks/stocks.module.css';
import {
  REJECT_LABEL,
  type Call,
  type DeskState,
  type HudState,
  type IbkrResearch,
  type Plan,
} from '@/lib/ibkr-hud';

const POLL_MS = 10_000;

const WINDOWS = [
  'engine',
  'account',
  'plans',
  'calls',
  'gate',
  'journal',
  'research',
  'rules',
  'roadmap',
];

type Payload = {
  hud?: HudState;
  desk?: DeskState;
  research?: IbkrResearch[];
  error?: string;
  missing?: boolean;
};

const LIMITS: Array<[string, string]> = [
  ['account', 'IBKR paper only. No live mode exists in the code.'],
  ['structures', 'Verticals, iron condors, butterflies, long calls and puts. Never naked.'],
  ['per trade', 'Max loss 1% of allocated capital (hard cap 2%), computed from the strikes.'],
  ['daily', '−2.5% realized + unrealized halts new entries for the day.'],
  ['weekly', '−5% flattens everything and locks the engine until a person reviews it.'],
  ['greeks', 'Net delta, gamma and vega caps; the engine sizes down before it refuses.'],
  ['liquidity', 'Legs under 5% bid-ask (or 5¢), spread under 10%, open interest 500+.'],
  ['events', 'No entry across earnings, FOMC or CPI. No calendar loaded means no entries.'],
  ['volatility', 'Credit only when implied vol is above realized; otherwise debit or nothing.'],
  ['orders', 'Limit only, from mid toward the approved limit, then cancel. Never market.'],
  ['expiry', 'Short legs near the money are closed at 21 days to expiry.'],
];

const ROADMAP: Array<{ phase: string; what: string; gate: string; done?: boolean; now?: boolean }> =
  [
    {
      phase: 'design',
      what: 'Rust engine, RiskGate, separation of duties',
      gate: 'owner approves',
      done: true,
    },
    {
      phase: 'engine',
      what: 'RiskGate with a test for every rejection, streaming, telemetry, this HUD',
      gate: 'tests clean, heartbeat on this page',
      now: true,
    },
    {
      phase: 'backtest',
      what: 'option history with fees and slippage, walk-forward out of sample',
      gate: 'positive after costs out of sample, worst week inside −5%',
    },
    {
      phase: 'connect',
      what: 'paper login and Client Portal Gateway on the VPS',
      gate: 'engine sees only a paper account',
    },
    {
      phase: 'shadow',
      what: 'engine judges and grades every intent, sends nothing',
      gate: '4 weeks of graded calls',
    },
    {
      phase: 'paper',
      what: 'paper orders, real fills',
      gate: '100+ trades over 6+ weeks, positive after fees',
    },
    { phase: 'real money', what: 'only the owner, by hand, in code', gate: 'owner decision' },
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
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-white/55">{children}</p>;
}

function ago(secs: number | null): string {
  if (secs === null) return 'never';
  if (secs < 90) return `${secs}s ago`;
  if (secs < 5400) return `${Math.round(secs / 60)}m ago`;
  if (secs < 172800) return `${Math.round(secs / 3600)}h ago`;
  return `${Math.round(secs / 86400)}d ago`;
}

function time(at: string): string {
  return new Date(at).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function price(p: number | null): string {
  if (p === null) return '—';
  return p < 0 ? `${Math.abs(p).toFixed(2)} cr` : `${p.toFixed(2)} db`;
}

function Decision({ c }: { c: Call }) {
  if (c.decision === 'approved') return <span className="text-vitae-green">APPROVED</span>;
  if (c.decision === 'rejected') return <span className="text-vitae-red">REJECTED</span>;
  return <span className="text-vitae-yellow">PENDING</span>;
}

function Verdict({ p }: { p: Plan }) {
  if (p.verdict === 'ENTER') return <span className="text-vitae-green">ENTER</span>;
  if (p.verdict === 'WATCH') return <span className="text-vitae-yellow">WATCH</span>;
  return <span className="text-vitae-gray">SKIP</span>;
}

const pct = (v: number | null) => (v === null ? '—' : `${v.toFixed(0)}%`);
const perShare = (v: number | null, credit: boolean) =>
  v === null ? '—' : `${v.toFixed(2)} ${credit ? 'cr' : 'db'}`;

function IbkrLink({ connected, mode }: { connected: boolean; mode: string | null }) {
  const live = mode === 'LIVE';
  const tint = live ? 'text-vitae-green' : 'text-vitae-cyan';
  return (
    <p className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-bold tracking-[0.2em]">
      <span className="relative inline-flex h-3 w-3" aria-hidden="true">
        {connected && (
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-vitae-green opacity-75" />
        )}
        <span
          className={`relative inline-flex h-3 w-3 rounded-full ${connected ? 'bg-vitae-green' : 'bg-vitae-red'}`}
        />
      </span>
      <span className={connected ? 'text-vitae-green' : 'text-vitae-red'}>
        {connected ? 'CONNECTED TO IBKR VIA VPS' : 'NOT CONNECTED TO IBKR'}
      </span>
      {connected && mode && (
        <span className={`rounded border border-current px-2 py-0.5 ${tint}`}>
          {live ? 'LIVE' : `${mode === 'PAPER' ? 'PAPER' : `${mode} · PAPER ACCOUNT`}`}
        </span>
      )}
    </p>
  );
}

const EXCHANGE: Record<string, string> = {
  SPY: 'AMEX',
  IWM: 'AMEX',
  TSM: 'NYSE',
  ORCL: 'NYSE',
  DELL: 'NYSE',
};

const SPANS: Array<{ range: string; label: string; candles: string }> = [
  { range: '1d|1', label: 'LIVE', candles: 'today, 1-minute candles' },
  { range: '1w|15', label: '1W', candles: '15-minute candles' },
  { range: '1m|30', label: '1M', candles: '30-minute candles' },
  { range: '3m|60', label: '3M', candles: 'hourly candles' },
  { range: '12m|1D', label: '1Y', candles: 'daily candles' },
  { range: '60m|1W', label: '5Y', candles: 'weekly candles' },
];

function TradeChart({ desk }: { desk: DeskState | undefined }) {
  const symbols = [
    ...new Set([...(desk?.watchlist ?? []), ...(desk?.plans ?? []).map((p) => p.symbol)]),
  ];
  const [picked, setPicked] = useState<string | null>(null);
  const [span, setSpan] = useState(0);
  const symbol = picked ?? (symbols.includes('NVDA') ? 'NVDA' : symbols[0]);
  if (!symbol) return null;
  const plan = desk?.plans.find((p) => p.symbol === symbol);
  const at = SPANS[span];
  return (
    <div className="mb-8">
      <div className="flex flex-wrap gap-2">
        {symbols.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setPicked(s)}
            aria-pressed={s === symbol}
            className={`${styles.tab} ${s === symbol ? styles.tabOn : ''}`}
          >
            {s}
          </button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          onClick={() => setSpan(0)}
          aria-pressed={span === 0}
          className={`${styles.tab} ${span === 0 ? styles.tabOn : ''}`}
        >
          <span className="relative mr-2 inline-flex h-2 w-2" aria-hidden="true">
            {span === 0 && (
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-black opacity-75" />
            )}
            <span
              className={`relative inline-flex h-2 w-2 rounded-full ${span === 0 ? 'bg-black' : 'bg-vitae-green'}`}
            />
          </span>
          LIVE
        </button>
        <button
          type="button"
          onClick={() => setSpan((n) => Math.min(SPANS.length - 1, n + 1))}
          disabled={span === SPANS.length - 1}
          aria-label="Zoom out one step"
          className={`${styles.tab} disabled:opacity-40`}
        >
          − zoom out
        </button>
        <button
          type="button"
          onClick={() => setSpan((n) => Math.max(0, n - 1))}
          disabled={span === 0}
          aria-label="Zoom in one step"
          className={`${styles.tab} disabled:opacity-40`}
        >
          + zoom in
        </button>
        <span className="text-vitae-gray">
          {SPANS.map((s) => s.label).join(' → ')} · showing{' '}
          <span className="text-white">{at.label}</span>, {at.candles}
        </span>
      </div>
      <div className={`${styles.chart} mt-3`}>
        <TvChart
          symbol={`${EXCHANGE[symbol] ?? 'NASDAQ'}:${symbol}`}
          name={symbol}
          range={at.range}
        />
      </div>
      {plan ? (
        <dl className={`${styles.facts} mt-4`}>
          <div>
            <dt>{symbol} plan</dt>
            <dd>
              {plan.structure}, expires {plan.expiry ?? '—'} · <Verdict p={plan} />
            </dd>
          </div>
          <div>
            <dt>price at scan</dt>
            <dd>{plan.spot !== null ? `$${usd(plan.spot)}` : '—'}</dd>
          </div>
          <div>
            <dt>breakeven</dt>
            <dd className="text-vitae-yellow">
              {plan.breakeven !== null ? `$${usd(plan.breakeven)}` : '—'}
            </dd>
          </div>
          <div>
            <dt>max loss</dt>
            <dd>{plan.maxLoss !== null ? `$${usd(plan.maxLoss)}` : '—'}</dd>
          </div>
        </dl>
      ) : (
        <p className="mt-3 text-xs text-vitae-gray">
          No plan for {symbol} yet. Its strikes and breakeven show here after the next scan.
        </p>
      )}
      <p className="mt-3 text-xs text-vitae-gray">
        Chart by TradingView. Its prices are TradingView&apos;s feed, not the desk&apos;s IBKR
        quotes.
      </p>
    </div>
  );
}

function Notes({ rows, empty }: { rows: IbkrResearch[]; empty: string }) {
  if (rows.length === 0) return <Empty>{empty}</Empty>;
  return (
    <ul className="space-y-5">
      {rows.map((r) => (
        <li key={r.id}>
          <p className="text-xs text-vitae-gray">
            {time(r.at)} ET
            {r.status && (
              <span
                className={`ml-2 ${r.status === 'passed' ? 'text-vitae-green' : r.status === 'failed' ? 'text-vitae-red' : 'text-vitae-yellow'}`}
              >
                {r.status.toUpperCase()}
              </span>
            )}
          </p>
          <p className="mt-1 font-bold text-white">{r.title}</p>
          <p className="mt-1 max-w-[72ch] whitespace-pre-line text-white/75">{r.body}</p>
        </li>
      ))}
    </ul>
  );
}

export default function Hud() {
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/ibkr', { cache: 'no-store' });
        const body = (await res.json()) as Payload;
        if (alive) {
          setData(body);
          setFailed(!res.ok);
        }
      } catch {
        if (alive) setFailed(true);
      }
    };
    void load();
    const t = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const hud = data?.hud;
  const research = data?.research ?? [];
  const desk = data?.desk;
  const e = hud?.engine;
  const statusText = !data
    ? 'loading'
    : e?.online
      ? `${e.mode} | live`
      : desk?.online
        ? `${desk.mode} | live`
        : 'engine offline';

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
            <span className={styles.statusInfo}>{statusText}</span>
          </nav>

          <div className="px-3 sm:px-7">
            <header className="pb-8 pt-9">
              {data && (
                <IbkrLink
                  connected={Boolean(e?.online || (desk?.online && desk.gateway === 'up'))}
                  mode={e?.online ? e.mode : (desk?.mode ?? null)}
                />
              )}
              <p className="text-xs font-bold tracking-[0.2em] text-vitae-yellow">
                PAPER ONLY · DEFINED RISK ONLY · NO CONTROLS ON THIS PAGE
              </p>
              <h1
                className={`${styles.brand} mt-3 text-4xl font-semibold text-vitae-green sm:text-5xl`}
              >
                IBKR
              </h1>
              <p className="mt-4 max-w-[68ch] text-white/70">
                An options bot on Interactive Brokers. A research layer reads the stock and crypto
                markets and proposes trades. A Rust engine checks every one against hard limits,
                sizes it, and works a limit order on a paper account. This page shows what the
                engine is doing, every call it judged and why, and what the research is learning.
                Everything here comes from the engine&apos;s own log. Nothing is sample data.
              </p>
              {data?.missing && (
                <p className="mt-4 text-vitae-yellow">
                  The engine&apos;s tables are not in the database yet. The engine has not run.
                </p>
              )}
              {failed && !data?.missing && (
                <p className="mt-4 text-vitae-red">
                  Could not read the engine&apos;s log{data?.error ? `: ${data.error}` : ''}.
                </p>
              )}
            </header>

            <Section
              id="engine"
              cmd="systemctl status"
              flags="ibkr-options-bot"
              label="Engine status"
            >
              {!e?.lastSeen && desk?.lastSeen ? (
                <dl className={styles.facts}>
                  <div>
                    <dt>desk</dt>
                    <dd className={desk.online ? 'text-vitae-green' : 'text-vitae-red'}>
                      {desk.online ? 'running' : 'offline'}
                    </dd>
                  </div>
                  <div>
                    <dt>mode</dt>
                    <dd className={desk.mode === 'LIVE' ? 'text-vitae-green' : 'text-vitae-cyan'}>
                      {desk.mode ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>last heartbeat</dt>
                    <dd>{ago(desk.ageSecs)}</dd>
                  </div>
                  <div>
                    <dt>IB Gateway</dt>
                    <dd className={desk.gateway === 'up' ? 'text-vitae-green' : 'text-vitae-red'}>
                      {desk.gateway ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>US market</dt>
                    <dd>{desk.marketOpen ? 'open' : 'closed'}</dd>
                  </div>
                  <div>
                    <dt>kill switch</dt>
                    <dd className={desk.kill ? 'text-vitae-red' : 'text-vitae-green'}>
                      {desk.kill ? 'ON, no new trades' : 'off'}
                    </dd>
                  </div>
                  {desk.note && (
                    <div>
                      <dt>note</dt>
                      <dd className="text-vitae-yellow">{desk.note}</dd>
                    </div>
                  )}
                </dl>
              ) : !e?.lastSeen ? (
                <Empty>
                  No heartbeat yet. The engine has not been started against an IBKR paper account.
                </Empty>
              ) : (
                <dl className={styles.facts}>
                  <div>
                    <dt>engine</dt>
                    <dd className={e.online ? 'text-vitae-green' : 'text-vitae-red'}>
                      {e.online ? 'running' : 'offline'}
                    </dd>
                  </div>
                  <div>
                    <dt>mode</dt>
                    <dd className={e.mode === 'LIVE' ? 'text-vitae-green' : 'text-vitae-cyan'}>
                      {e.mode ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>last heartbeat</dt>
                    <dd>{ago(e.ageSecs)}</dd>
                  </div>
                  <div>
                    <dt>market data</dt>
                    <dd className={e.stream ? 'text-vitae-green' : 'text-vitae-red'}>
                      {e.stream ? 'streaming' : 'down'}
                    </dd>
                  </div>
                  <div>
                    <dt>event calendar</dt>
                    <dd className={e.calendarLoaded ? 'text-vitae-green' : 'text-vitae-yellow'}>
                      {e.calendarLoaded ? 'loaded' : 'missing: no entries'}
                    </dd>
                  </div>
                  <div>
                    <dt>weekly lock</dt>
                    <dd className={e.locked ? 'text-vitae-red' : 'text-vitae-green'}>
                      {e.locked ? 'LOCKED, needs review' : 'clear'}
                    </dd>
                  </div>
                  {e.error && (
                    <div>
                      <dt>error</dt>
                      <dd className="text-vitae-red">{e.error}</dd>
                    </div>
                  )}
                </dl>
              )}
            </Section>

            <Section id="account" cmd="account" flags="--paper" label="Paper account">
              {!hud?.account && desk?.account ? (
                <>
                  <p className="text-xs tracking-wider text-vitae-cyan">
                    NET LIQUIDATION · IBKR PAPER
                  </p>
                  <p className={`${styles.equity} mt-2 !text-vitae-cyan`}>
                    ${usd(desk.account.netLiq)}
                  </p>
                  <dl className={`${styles.facts} mt-4`}>
                    <div>
                      <dt>today</dt>
                      <dd className={tone(desk.account.dayPnl)}>
                        {signedUsd(desk.account.dayPnl)}
                      </dd>
                    </div>
                    <div>
                      <dt>buying power</dt>
                      <dd>${usd(desk.account.buyingPower)}</dd>
                    </div>
                    <div>
                      <dt>open risk</dt>
                      <dd>${usd(desk.account.openRisk)}</dd>
                    </div>
                    <div>
                      <dt>open positions</dt>
                      <dd>{desk.account.openPositions}</dd>
                    </div>
                    <div>
                      <dt>working orders</dt>
                      <dd>{desk.account.workingOrders}</dd>
                    </div>
                  </dl>
                </>
              ) : !hud?.account ? (
                <Empty>No account reading yet.</Empty>
              ) : (
                <>
                  <p className="text-xs tracking-wider text-vitae-cyan">
                    NET LIQUIDATION · IBKR PAPER
                  </p>
                  <p className={`${styles.equity} mt-2 !text-vitae-cyan`}>
                    ${usd(hud.account.netLiq)}
                  </p>
                  <dl className={`${styles.facts} mt-4`}>
                    <div>
                      <dt>today</dt>
                      <dd className={tone(hud.account.dayPnl)}>{signedUsd(hud.account.dayPnl)}</dd>
                    </div>
                    <div>
                      <dt>this week</dt>
                      <dd className={tone(hud.account.weekPnl)}>
                        {signedUsd(hud.account.weekPnl)}
                      </dd>
                    </div>
                    <div>
                      <dt>open legs</dt>
                      <dd>{hud.account.openPositions}</dd>
                    </div>
                    <div>
                      <dt>net delta</dt>
                      <dd>{hud.account.delta.toFixed(0)} sh</dd>
                    </div>
                    <div>
                      <dt>net gamma</dt>
                      <dd>{hud.account.gamma.toFixed(1)}</dd>
                    </div>
                    <div>
                      <dt>net vega</dt>
                      <dd>${hud.account.vega.toFixed(0)}</dd>
                    </div>
                  </dl>
                </>
              )}
            </Section>

            <Section
              id="plans"
              cmd="scan"
              flags="--watchlist --why"
              label="What the desk is planning: its latest scan of every watchlist stock"
            >
              <TradeChart desk={desk} />
              {!desk || desk.plans.length === 0 ? (
                <Empty>
                  No scan yet. The desk scans the watchlist every five minutes while the US market
                  is open, 9:30 AM to 4:00 PM ET. Every candidate spread lands here with its verdict
                  and each reason.
                </Empty>
              ) : (
                <>
                  <p className="mb-3 text-xs text-vitae-gray">
                    last scan {desk.lastScan ? `${time(desk.lastScan)} ET` : '—'} ·{' '}
                    {desk.counts.enter} enter · {desk.counts.watch} watch · {desk.counts.skip} skip
                    {desk.mode === 'PAPER'
                      ? ' · ENTER sends a one-contract paper limit order'
                      : ' · nothing is sent in this mode'}
                  </p>
                  <div className="-mx-3 overflow-x-auto px-3 sm:mx-0 sm:px-0">
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>symbol</th>
                          <th>trend</th>
                          <th>trade</th>
                          <th>expiry</th>
                          <th>price</th>
                          <th>max loss</th>
                          <th>market</th>
                          <th>model</th>
                          <th>edge</th>
                          <th>verdict</th>
                          <th>why</th>
                        </tr>
                      </thead>
                      <tbody>
                        {desk.plans.slice(0, 80).map((p) => (
                          <tr key={p.id}>
                            <td className="font-bold">{p.symbol}</td>
                            <td>{p.trend}</td>
                            <td>{p.structure}</td>
                            <td>{p.expiry ?? '—'}</td>
                            <td>{perShare(p.price, p.credit)}</td>
                            <td>{p.maxLoss !== null ? `$${usd(p.maxLoss)}` : '—'}</td>
                            <td>{pct(p.market)}</td>
                            <td>{pct(p.model)}</td>
                            <td>{p.edge !== null ? `${p.edge.toFixed(1)} pts` : '—'}</td>
                            <td>
                              <Verdict p={p} />
                            </td>
                            <td className="text-white/70">{p.reasons.join('; ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {desk && desk.orders.length > 0 && (
                <div className="mt-6">
                  <p className="mb-2 text-xs tracking-wider text-vitae-cyan">WORKING ORDERS</p>
                  <ul className="space-y-1">
                    {desk.orders.map((o) => (
                      <li key={o.order_key}>
                        <span className="font-bold">{o.symbol}</span> {o.action} {o.contracts} ×{' '}
                        {o.structure} @ {o.limit_price?.toFixed(2) ?? '—'}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {desk && desk.positions.length > 0 && (
                <div className="mt-6">
                  <p className="mb-2 text-xs tracking-wider text-vitae-cyan">OPEN POSITIONS</p>
                  <ul className="space-y-1">
                    {desk.positions.map((p) => (
                      <li key={p.position_key}>
                        <span className="font-bold">{p.symbol}</span> {p.contracts} × {p.structure},
                        in at {p.entry_price?.toFixed(2) ?? '—'}, now {p.mark?.toFixed(2) ?? '—'}
                        {p.pnl !== null && (
                          <span className={`ml-2 ${tone(p.pnl)}`}>{signedUsd(p.pnl)}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Section>

            <Section
              id="calls"
              cmd="tail"
              flags="intents --decisions"
              label="Every trade proposed and what the engine decided"
            >
              {!hud || hud.calls.length === 0 ? (
                <Empty>No trades proposed yet.</Empty>
              ) : (
                <>
                  <p className="mb-3 text-xs text-vitae-gray">
                    {hud.counts.intents} proposed · {hud.counts.approved} approved ·{' '}
                    {hud.counts.rejected} rejected · {hud.counts.filled} filled
                  </p>
                  <div className="-mx-3 overflow-x-auto px-3 sm:mx-0 sm:px-0">
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>time ET</th>
                          <th>symbol</th>
                          <th>trade</th>
                          <th>expiry</th>
                          <th>limit</th>
                          <th>decision</th>
                          <th>size</th>
                          <th>max loss</th>
                          <th>why / fill</th>
                        </tr>
                      </thead>
                      <tbody>
                        {hud.calls.slice(0, 50).map((c) => (
                          <tr key={c.key} title={c.rationale || undefined}>
                            <td>{time(c.at)}</td>
                            <td className="font-bold">{c.underlying}</td>
                            <td>
                              {c.closing ? 'close ' : ''}
                              {c.legs}
                            </td>
                            <td>{c.expiry ?? '—'}</td>
                            <td>{price(c.limit)}</td>
                            <td>
                              <Decision c={c} />
                            </td>
                            <td>{c.spreads ?? '—'}</td>
                            <td>{c.maxLoss !== null ? `$${usd(c.maxLoss)}` : '—'}</td>
                            <td className="text-white/70">
                              {c.execution ??
                                (c.code
                                  ? (REJECT_LABEL[c.code] ?? c.code)
                                  : c.mode === 'SHADOW' && c.decision === 'approved'
                                    ? 'shadow: not sent'
                                    : '')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Section>

            <Section
              id="gate"
              cmd="riskgate"
              flags="--why-not"
              label="Why the RiskGate said no, and the limits it enforces"
            >
              {hud && hud.rejects.length > 0 && (
                <ul className="mb-6 space-y-1">
                  {hud.rejects.map((r) => (
                    <li key={r.code}>
                      <span className="inline-block w-10 text-right text-vitae-red">{r.count}</span>
                      <span className="ml-3 text-white">{REJECT_LABEL[r.code] ?? r.code}</span>
                    </li>
                  ))}
                </ul>
              )}
              <dl className={styles.facts}>
                {LIMITS.map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd className="text-white/80">{v}</dd>
                  </div>
                ))}
              </dl>
            </Section>

            <Section id="journal" cmd="cat" flags="journal.md" label="What the bot learned">
              <Notes
                rows={research.filter((r) => r.kind === 'journal')}
                empty="No lessons yet. The journal starts once the engine has graded calls."
              />
            </Section>

            <Section
              id="research"
              cmd="ls"
              flags="research/stocks research/crypto"
              label="Stock market and crypto research"
            >
              <Notes
                rows={research.filter((r) => r.kind === 'market' || r.kind === 'crypto')}
                empty="No research notes posted yet."
              />
            </Section>

            <Section
              id="rules"
              cmd="grep"
              flags="-r 'rule' cards/"
              label="Trading ideas under test"
            >
              <Notes
                rows={research.filter((r) => r.kind === 'rule')}
                empty="No rule cards yet. Each trading idea gets a card here with its test and result, failures included."
              />
            </Section>

            <Section id="roadmap" cmd="cat" flags="ROADMAP" label="Roadmap and gates">
              <ol className="space-y-3">
                {ROADMAP.map((r) => (
                  <li key={r.phase} className="grid gap-1 sm:grid-cols-[9rem_1fr]">
                    <span
                      className={
                        r.done
                          ? 'text-vitae-green'
                          : r.now
                            ? 'text-vitae-yellow'
                            : 'text-vitae-gray'
                      }
                    >
                      {r.done ? '✓' : r.now ? '▶' : '○'} {r.phase}
                    </span>
                    <span>
                      <span className="text-white">{r.what}</span>
                      <span className="block text-xs text-vitae-gray">gate: {r.gate}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </Section>
          </div>
          <footer className="border-t border-white/10 px-3 py-5 text-center text-xs sm:px-7">
            <Link href="/ibkr/whitepaper" className="text-vitae-green hover:underline">
              IBKR WHITE PAPER
            </Link>
          </footer>
        </div>
      </div>
    </main>
  );
}
