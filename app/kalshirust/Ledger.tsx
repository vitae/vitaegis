'use client';

// Every 15-minute window, newest first, in one scrolling table. A window the bot traded is
// magenta, with one line per trade: when it bought, which way, what it paid and what it made.
// Paper trades (the $10,000 simulated account the bot trades beside the real one) are cyan.

import { useRiskBets } from './useRisk';
import { record, ruleOf } from '@/lib/kalshirust-scoreboard';
import { useMemo, useState } from 'react';
import {
  dollars,
  PAPER_BANKROLL_CENTS,
  sideLabel,
  signedDollars,
  WINDOW_SECS,
  type PaperAccount,
  type Trade,
} from '@/lib/kalshirust';
import { liveOutcome, liveTally, type LedgerRow } from '@/lib/kalshirust-patterns';
import {
  cents,
  clock,
  clockSeconds,
  countdown,
  day,
  hst,
  plusMmss,
  signedPct,
  Stat,
  TickerLink,
  tone,
  usd,
} from './ui';

/** A trade the bot placed while the RISK button was on. */
const inRisk = (t: { mode: string | null }) => t.mode?.includes('RISK') === true;

type Filter = 'all' | 'risk' | 'live' | 'liveWon' | 'liveLost' | 'paper' | 'yours';

const SHOW: Record<Filter, (r: LedgerRow) => boolean> = {
  all: () => true,
  risk: (r) => r.trades.some(inRisk),
  live: (r) => liveOutcome(r.trades) != null,
  liveWon: (r) => liveOutcome(r.trades) === 'won',
  liveLost: (r) => liveOutcome(r.trades) === 'lost',
  paper: (r) => r.paper.length > 0,
  yours: (r) => (r.yours?.length ?? 0) > 0,
};

/** The chip when it is the one pressed, and its resting colour; live chips keep their colour at rest. */
const CHIP_ON: Record<Filter, string> = {
  all: 'bg-white/20 text-white',
  risk: 'bg-vitae-yellow text-black',
  live: 'bg-vitae-magenta text-black',
  liveWon: 'bg-vitae-green text-black',
  liveLost: 'bg-vitae-red text-black',
  paper: 'bg-vitae-cyan text-black',
  yours: 'bg-vitae-orange text-black',
};
const CHIP_OFF: Record<Filter, string> = {
  all: 'text-white/60 hover:text-white',
  risk: 'text-vitae-yellow/80 hover:text-vitae-yellow',
  live: 'text-vitae-magenta/80 hover:text-vitae-magenta',
  liveWon: 'text-vitae-green/80 hover:text-vitae-green',
  liveLost: 'text-vitae-red/80 hover:text-vitae-red',
  paper: 'text-vitae-cyan/80 hover:text-vitae-cyan',
  yours: 'text-vitae-orange/80 hover:text-vitae-orange',
};
const EMPTY: Record<Filter, string> = {
  all: 'No windows recorded yet.',
  risk: 'No windows traded in RISK mode yet.',
  live: 'No live trades yet.',
  liveWon: 'No live wins yet.',
  liveLost: 'No live losses yet.',
  paper: 'No paper trades yet.',
  yours: 'No Your Account bets yet since the last reset.',
};

const HEADS: { label: string; right?: boolean }[] = [
  { label: 'Window' },
  { label: 'Market' },
  { label: 'Strike', right: true },
  { label: 'Settled', right: true },
  { label: 'Side' },
  { label: 'Closed' },
  { label: 'Bet', right: true },
  { label: 'Expected win', right: true },
  { label: 'Result' },
  { label: 'Bought at' },
  { label: 'Profit / loss', right: true },
];

const cell = 'whitespace-nowrap px-2 py-1.5';

/** What a bet pays if its side wins, after Kalshi's fee; null without a price or a count. */
function expectedWinCents(t: Trade): number | null {
  if (t.count == null || t.priceCents == null) return null;
  return t.count * (100 - t.priceCents) - (t.feeCents ?? 0);
}

/** The window's total after fees over its settled trades, or null before any settled. */
function windowTotal(trades: Trade[]): number | null {
  const settled = trades.filter((t) => t.pnlCents != null);
  return settled.length ? settled.reduce((a, t) => a + (t.pnlCents as number), 0) : null;
}

/** Profit or loss for one window in a box: green when it made money, red when it lost. */
function TotalBox({
  pnlCents,
  paper,
  risk,
  yours,
}: {
  pnlCents: number;
  paper?: boolean;
  risk?: boolean;
  yours?: boolean;
}) {
  const won = pnlCents > 0;
  const even = pnlCents === 0;
  const look = risk
    ? 'border-vitae-yellow/60 bg-vitae-yellow/10 text-vitae-yellow'
    : yours
      ? 'border-vitae-orange/60 bg-vitae-orange/10 text-vitae-orange'
      : paper
        ? 'border-vitae-cyan/60 bg-vitae-cyan/10 text-vitae-cyan'
        : even
          ? 'border-white/30 bg-white/5 text-white/70'
          : won
            ? 'border-vitae-green/60 bg-vitae-green/10 text-vitae-green'
            : 'border-vitae-red/60 bg-vitae-red/10 text-vitae-red';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${look}`}
      title={
        yours
          ? 'what Your Account’s real bets on this window made together, after fees'
          : risk
            ? 'what this window’s paper trades plus the extra paper bets RISK mode would have placed, a projection, not real money'
            : paper
              ? 'what this window’s paper trades made together on the $10,000 paper account, not real money'
              : 'this window’s trades together, after fees'
      }
    >
      {even ? 'Even' : won ? 'Profit' : 'Loss'} {signedDollars(pnlCents)}
      {(paper || risk || yours) && (
        <span className="text-[9px] font-normal uppercase tracking-[0.15em] opacity-80">
          {risk ? 'risk' : yours ? 'yours' : 'paper'}
        </span>
      )}
    </span>
  );
}

export default function Ledger({
  rows,
  now,
  since,
  paper,
}: {
  rows: LedgerRow[];
  now: number;
  since: string | null;
  paper: PaperAccount | null;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const riskBets = useRiskBets();
  const riskExtra = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of riskBets ?? []) m.set(b.ticker, (m.get(b.ticker) ?? 0) + b.pnlCents);
    return m;
  }, [riskBets]);
  const shown = useMemo(() => rows.filter(SHOW[filter]), [rows, filter]);
  const stats = useMemo(() => {
    const closed = rows.filter((r) => !r.open && r.outcome != null);
    const trades = rows.flatMap((r) => r.trades);
    const settled = trades.filter((t) => t.pnlCents != null);
    const wins = settled.filter((t) => (t.pnlCents as number) > 0).length;
    const net = settled.reduce((a, t) => a + (t.pnlCents as number), 0);
    const outcomes = rows.map((r) => liveOutcome(r.trades));
    const hand = trades.filter((t) => t.source === 'manual');
    const handSettled = hand.filter((t) => t.pnlCents != null);
    return {
      hand: {
        trades: hand.length,
        settled: handSettled.length,
        pnlCents: handSettled.reduce((a, t) => a + (t.pnlCents as number), 0),
        expectedCents: hand.reduce((a, t) => a + (expectedWinCents(t) ?? 0), 0),
      },
      live: liveTally(trades),
      liveWindows: outcomes.filter((o) => o != null).length,
      liveWon: outcomes.filter((o) => o === 'won').length,
      liveLost: outcomes.filter((o) => o === 'lost').length,
      paperWindows: rows.filter((r) => r.paper.length > 0).length,
      yoursWindows: rows.filter((r) => (r.yours?.length ?? 0) > 0).length,
      windows: rows.length,
      traded: rows.filter((r) => r.trades.length > 0).length,
      risk: rows.filter((r) => r.trades.some(inRisk)).length,
      ups: closed.filter((r) => r.outcome === 'UP').length,
      downs: closed.filter((r) => r.outcome === 'DOWN').length,
      trades: trades.length,
      settled: settled.length,
      wins,
      net,
    };
  }, [rows]);

  const pr = useMemo(() => record(paper?.trades ?? []), [paper]);

  return (
    <div>
      <div className="grid grid-cols-2 gap-2 sm:gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Windows tracked" value={String(stats.windows)} />
        <Stat
          label="Windows traded"
          value={String(stats.traded)}
          sub={
            stats.windows
              ? `${Math.round((stats.traded / stats.windows) * 100)}% of them`
              : undefined
          }
          toneClass="text-vitae-magenta"
        />
        <Stat label="Closed UP / DOWN" value={`${stats.ups} / ${stats.downs}`} />
        <Stat label="Trades" value={String(stats.trades)} sub={`${stats.settled} settled`} />
        <Stat
          label={
            <>
              <span className="text-vitae-green">Won</span> /{' '}
              <span className="text-vitae-red">lost</span>
            </>
          }
          value={
            <>
              <span className="text-vitae-green">{stats.wins}</span> /{' '}
              <span className="text-vitae-red">{stats.settled - stats.wins}</span>
            </>
          }
          sub={stats.settled ? `${Math.round((stats.wins / stats.settled) * 100)}% won` : undefined}
        />
        <Stat
          label="Net profit / loss"
          value={stats.settled ? signedDollars(stats.net) : '—'}
          sub={
            stats.settled
              ? `${signedDollars(Math.round(stats.net / stats.settled))} a trade, after fees`
              : undefined
          }
          toneClass={tone(stats.settled ? stats.net : null)}
        />
        <Stat
          label={<span className="text-vitae-green">Live trades</span>}
          value={
            stats.live.settled ? (
              <>
                <span className="text-vitae-green">{stats.live.wins}</span> /{' '}
                <span className="text-vitae-red">{stats.live.settled - stats.live.wins}</span>
              </>
            ) : (
              String(stats.live.trades)
            )
          }
          sub={
            stats.live.settled
              ? `${stats.live.trades} real trades · ${signedDollars(stats.live.pnlCents)} after fees`
              : stats.live.trades
                ? 'pending'
                : 'none yet'
          }
          toneClass="text-vitae-green"
        />
        <Stat
          label="Your buys"
          value={
            stats.hand.settled
              ? signedDollars(stats.hand.pnlCents)
              : stats.hand.trades
                ? 'pending'
                : '—'
          }
          sub={
            stats.hand.trades
              ? `${stats.hand.trades} tapped · ${signedDollars(stats.hand.expectedCents)} expected if every one won`
              : 'none yet'
          }
          toneClass={tone(stats.hand.settled ? stats.hand.pnlCents : null)}
        />
        {paper && (
          <Stat
            label={<span className="text-vitae-cyan">Paper account</span>}
            value={dollars(paper.balanceCents)}
            sub={`from ${dollars(PAPER_BANKROLL_CENTS)} · ${signedDollars(paper.balanceCents - PAPER_BANKROLL_CENTS)} cash change`}
            toneClass="text-vitae-cyan"
          />
        )}
        {paper && (
          <Stat
            label={<span className="text-vitae-cyan">Paper trades</span>}
            value={
              pr.settled ? (
                <>
                  <span className="text-vitae-green">{pr.wins}</span> /{' '}
                  <span className="text-vitae-red">{pr.losses}</span>
                </>
              ) : (
                String(pr.trades)
              )
            }
            sub={
              pr.trades
                ? [
                    `${pr.trades} trades`,
                    pr.settled ? `${Math.round((pr.wins / pr.settled) * 100)}% won` : null,
                    pr.settled ? `${signedDollars(pr.pnlCents)} after fees` : null,
                    pr.trades > pr.settled ? `${pr.trades - pr.settled} open` : null,
                    `staked ${dollars(pr.stakedCents)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : 'none yet'
            }
            toneClass="text-vitae-cyan"
          />
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-xs text-white/60">
          <span className="inline-block h-3 w-3 rounded-sm bg-vitae-magenta" aria-hidden />
          Orange rows are Your Account&apos;s real bets. Magenta rows are windows the bot traded
          with real money; the live filters show only those windows, won or lost by their total. The
          box under a window is its total after fees, green for profit and red for loss. Cyan lines
          are paper trades: the live rules at their real stakes on a {dollars(
            PAPER_BANKROLL_CENTS,
          )}{' '}
          paper account, taken beside the real trades.
        </p>
        <div
          className="flex max-w-full overflow-x-auto rounded-lg border border-white/15 text-xs"
          role="group"
          aria-label="Rows shown"
        >
          {(
            [
              ['all', `All Windows (${stats.windows})`],
              ['live', `Live Trades (${stats.liveWindows})`],
              ['liveWon', `Live Wins (${stats.liveWon})`],
              ['liveLost', `Live Losses (${stats.liveLost})`],
              ['risk', `Risk Only (${stats.risk})`],
              ['paper', `Paper (${stats.paperWindows})`],
              ['yours', `Your Account (${stats.yoursWindows})`],
            ] as [Filter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={`whitespace-nowrap px-3 py-1.5 first:rounded-l-lg last:rounded-r-lg ${filter === key ? CHIP_ON[key] : CHIP_OFF[key]}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="glass-panel mt-3 overflow-hidden rounded-2xl">
        <p className="border-b border-white/10 px-4 py-2 text-xs font-semibold uppercase tracking-[0.18em] text-white/80">
          Chart Starts {since ? `${hst(since)} HST` : '—'}
        </p>
        <div
          className="max-h-[560px] overflow-auto"
          tabIndex={0}
          role="region"
          aria-label="Window ledger, scrollable"
        >
          <table className="w-full border-separate border-spacing-0 text-left text-xs">
            <thead className="text-[9px] uppercase tracking-[0.1em] text-white/60">
              <tr>
                {HEADS.map((h) => (
                  <th
                    key={h.label}
                    className={`sticky top-0 z-10 whitespace-nowrap border-b border-white/15 bg-black/70 px-2 py-2 font-medium backdrop-blur-md ${h.right ? 'text-right' : ''}`}
                  >
                    {h.label === 'Profit / loss' ? (
                      <>
                        <span className="text-vitae-green">Profit</span> /{' '}
                        <span className="text-vitae-red">loss</span>
                      </>
                    ) : (
                      h.label
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr>
                  <td colSpan={HEADS.length} className="px-4 py-8 text-center text-white/60">
                    {EMPTY[filter]}
                  </td>
                </tr>
              )}
              {shown.map((r) => {
                const yoursLines = r.yours ?? [];
                const traded = r.trades.length > 0;
                const yoursOnly = !traded && yoursLines.length > 0;
                const paperOnly = !traded && !yoursOnly && r.paper.length > 0;
                const lines = [
                  ...r.trades.map((t) => ({ t, paper: false, yours: false })),
                  ...yoursLines.map((t) => ({ t, paper: false, yours: true })),
                  ...r.paper.map((t) => ({ t, paper: true, yours: false })),
                ];
                const span = Math.max(1, lines.length);
                const realTotal = windowTotal(r.trades);
                const paperTotal = windowTotal(r.paper);
                const yoursTotal = windowTotal(yoursLines);
                const edge = 'border-t border-white/10';
                const windowCells = (
                  <>
                    <td
                      rowSpan={span}
                      className={`${cell} ${edge} align-top`}
                      style={
                        traded
                          ? { boxShadow: 'inset 3px 0 0 #ff00ff' }
                          : yoursOnly
                            ? { boxShadow: 'inset 3px 0 0 #ff8000' }
                            : paperOnly
                              ? { boxShadow: 'inset 3px 0 0 #00ffff' }
                              : undefined
                      }
                    >
                      <span
                        className={
                          traded
                            ? 'font-semibold text-vitae-magenta'
                            : yoursOnly
                              ? 'font-semibold text-vitae-orange'
                              : paperOnly
                                ? 'font-semibold text-vitae-cyan'
                                : 'text-white/80'
                        }
                      >
                        {clock(r.openMs)} – {clock(r.closeMs)}
                      </span>
                      <span className="ml-1.5 text-[10px] text-white/60">{day(r.closeMs)}</span>
                      {(realTotal != null ||
                        yoursTotal != null ||
                        paperTotal != null ||
                        riskExtra.has(r.ticker)) && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {realTotal != null && <TotalBox pnlCents={realTotal} />}
                          {yoursTotal != null && <TotalBox pnlCents={yoursTotal} yours />}
                          {paperTotal != null && <TotalBox pnlCents={paperTotal} paper />}
                          {(paperTotal != null || riskExtra.has(r.ticker)) && (
                            <TotalBox
                              pnlCents={(paperTotal ?? 0) + (riskExtra.get(r.ticker) ?? 0)}
                              risk
                            />
                          )}
                        </div>
                      )}
                    </td>
                    <td rowSpan={span} className={`${cell} ${edge} align-top`}>
                      <TickerLink ticker={r.ticker} />
                    </td>
                    <td
                      rowSpan={span}
                      className={`${cell} ${edge} text-right align-top text-white/80`}
                    >
                      {usd(r.strike)}
                    </td>
                    <td
                      rowSpan={span}
                      className={`${cell} ${edge} text-right align-top text-white/80`}
                    >
                      {r.open ? (
                        <span className="text-white/60">
                          {r.closeMs > now
                            ? `closes in ${countdown(Math.round((r.closeMs - now) / 1000))}`
                            : 'settling…'}
                        </span>
                      ) : (
                        usd(r.settled)
                      )}
                    </td>
                  </>
                );
                const closedCell = (
                  <td rowSpan={span} className={`${cell} ${edge} align-top`}>
                    {r.outcome ? (
                      <>
                        <span
                          className={`font-semibold ${r.outcome === 'UP' ? 'text-vitae-green' : 'text-vitae-red'}`}
                        >
                          {r.outcome === 'UP' ? '▲ UP' : '▼ DOWN'}
                        </span>
                        <span className="ml-1.5 text-[10px] text-white/60">
                          {signedPct(r.move, 3)}
                        </span>
                      </>
                    ) : (
                      <span className="text-white/60">{r.open ? 'open' : '—'}</span>
                    )}
                  </td>
                );
                if (lines.length === 0) {
                  return (
                    <tr key={r.ticker} className="text-white/60">
                      {windowCells}
                      <td className={`${cell} ${edge} text-white/35`}>—</td>
                      {closedCell}
                      <td colSpan={5} className={`${cell} ${edge} text-white/35`}>
                        no trade
                      </td>
                    </tr>
                  );
                }
                return lines.map(({ t, paper, yours }, i) => {
                  const settled = t.pnlCents != null;
                  const win = settled && (t.pnlCents as number) > 0;
                  const line =
                    i === 0
                      ? edge
                      : paper
                        ? 'border-t border-vitae-cyan/20'
                        : yours
                          ? 'border-t border-vitae-orange/20'
                          : 'border-t border-vitae-magenta/20';
                  return (
                    <tr
                      key={t.id}
                      className={
                        paper
                          ? 'bg-vitae-cyan/10 text-vitae-cyan'
                          : yours
                            ? 'bg-vitae-orange/10'
                            : 'bg-vitae-magenta/10'
                      }
                    >
                      {i === 0 && windowCells}
                      <td className={`${cell} ${line}`}>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${t.side === 'yes' ? 'border-vitae-green/60 text-vitae-green' : 'border-vitae-red/60 text-vitae-red'}`}
                        >
                          {t.side === 'yes' ? '▲' : '▼'} {sideLabel(t.side, t.ticker)}
                        </span>
                        {paper ? (
                          <span className="ml-1.5 rounded border border-vitae-cyan/60 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-[0.15em] text-vitae-cyan">
                            paper
                          </span>
                        ) : yours ? (
                          <span className="ml-1.5 rounded border border-vitae-orange/60 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-[0.15em] text-vitae-orange">
                            yours
                          </span>
                        ) : t.live ? (
                          <span className="ml-1.5 rounded border border-vitae-green/60 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-[0.15em] text-vitae-green">
                            live
                          </span>
                        ) : (
                          <span className="ml-1.5 text-[9px] uppercase tracking-[0.15em] text-vitae-cyan">
                            paper
                          </span>
                        )}
                      </td>
                      {i === 0 && closedCell}
                      <td
                        className={`${cell} ${line} text-right ${paper ? 'text-vitae-cyan' : 'text-white/80'}`}
                        title={`cost ${dollars(t.costCents)} + fee ${dollars(t.feeCents)}`}
                      >
                        {cents(t.priceCents)} × {t.count ?? '—'}
                        <span className="ml-1.5 text-[10px] text-white/60">
                          {dollars((t.costCents ?? 0) + (t.feeCents ?? 0))}
                        </span>
                      </td>
                      <td
                        className={`${cell} ${line} text-right ${paper ? 'text-vitae-cyan/80' : 'text-vitae-green/80'}`}
                        title="what the bet pays if its side wins, after the fee"
                      >
                        {expectedWinCents(t) == null ? '—' : signedDollars(expectedWinCents(t))}
                      </td>
                      <td className={`${cell} ${line}`}>
                        {settled ? (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${win ? 'border-vitae-green/60 text-vitae-green' : 'border-vitae-red/60 text-vitae-red'}`}
                          >
                            {win ? 'WON' : 'LOST'}
                          </span>
                        ) : (
                          <span className="text-white/60">pending</span>
                        )}
                      </td>
                      <td className={`${cell} ${line}`}>
                        <span
                          className={`font-semibold ${paper ? 'text-vitae-cyan' : yours ? 'text-vitae-orange' : 'text-vitae-magenta'}`}
                        >
                          {clockSeconds(Date.parse(t.at))}
                        </span>
                        <span className="ml-1.5 text-[10px] text-white/60">
                          {t.enteredAfterOpenSecs == null
                            ? ''
                            : `${plusMmss(t.enteredAfterOpenSecs)} in · ${plusMmss(WINDOW_SECS - t.enteredAfterOpenSecs).slice(1)} left`}
                        </span>
                        {paper && (
                          <span className="ml-1.5 text-[10px] font-semibold text-vitae-cyan/90">
                            {ruleOf(t)} rule
                          </span>
                        )}
                      </td>
                      <td
                        className={`${cell} ${line} text-right font-semibold ${paper ? 'text-sm text-vitae-cyan' : `text-base ${tone(t.pnlCents)}`}`}
                        title={
                          paper
                            ? 'the paper trade on the $10,000 paper account, not real money'
                            : undefined
                        }
                      >
                        {settled ? signedDollars(t.pnlCents) : '—'}
                      </td>
                    </tr>
                  );
                });
              })}
            </tbody>
          </table>
        </div>
      </div>
      <p className="mt-2 text-[11px] text-white/60">
        Profit and loss is after Kalshi&apos;s fee. Hover a bet for its cost and fee. Times are
        Honolulu; scroll for older windows.
      </p>
    </div>
  );
}
