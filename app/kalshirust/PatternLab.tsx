'use client';

// The pattern lab: whether the bot's wins pay for its losses, where its trades do well or badly,
// and what the market's own record says about every price and time pocket.

import { useEffect, useMemo, useState } from 'react';
import { sideLabel, signedDollars, type Trade } from '@/lib/kalshirust';
import {
  breakdowns,
  CALIBRATION_MIN_SAMPLE,
  cellSignal,
  edgeMath,
  findings,
  leadFraction,
  leadSetupRecord,
  paperByLead,
  paperIdeaLabel,
  paperIdeas,
  topPaperTrades,
  type Bucket,
  type CalibrationCell,
} from '@/lib/kalshirust-patterns';
import { cents, hst, mmss, pct, signedPct, Stat, SubHead, tone } from './ui';

interface Calibration {
  cells: CalibrationCell[];
  windows: number;
  asOf: string;
}

const REFRESH_MS = 15 * 60_000;
const BANDS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90];

const VERDICTS = {
  profitable: { label: 'Edge proven', className: 'text-vitae-green' },
  losing: { label: 'Losing', className: 'text-vitae-red' },
  unproven: { label: 'Not proven yet', className: 'text-vitae-yellow' },
};
const DOTS = { good: 'bg-vitae-green', bad: 'bg-vitae-red', note: 'bg-white/40' };

function BucketTable({ title, rows }: { title: string; rows: Bucket[] }) {
  const used = rows.filter((r) => r.trades > 0);
  return (
    <div className="glass-panel rounded-2xl p-4">
      <SubHead>{title}</SubHead>
      {used.length === 0 ? (
        <p className="mt-3 text-sm text-white/60">No settled trades yet.</p>
      ) : (
        <table className="mt-2 w-full text-left text-sm">
          <thead className="text-[10px] uppercase tracking-[0.15em] text-white/60">
            <tr>
              <th className="py-1.5 font-medium" />
              <th className="py-1.5 text-right font-medium">Trades</th>
              <th className="py-1.5 text-right font-medium">Won</th>
              <th className="py-1.5 text-right font-medium">Needs</th>
              <th className="py-1.5 text-right font-medium">Net</th>
            </tr>
          </thead>
          <tbody>
            {used.map((r) => {
              const short = r.winRate != null && r.needs != null && r.winRate < r.needs;
              return (
                <tr key={r.key} className="border-t border-white/10 text-white/80">
                  <td className="py-1.5">{r.label}</td>
                  <td className="py-1.5 text-right">{r.trades}</td>
                  <td
                    className={`py-1.5 text-right ${short ? 'text-vitae-red' : 'text-vitae-green'}`}
                  >
                    {pct(r.winRate)}
                  </td>
                  <td className="py-1.5 text-right text-white/60">{pct(r.needs)}</td>
                  <td className={`py-1.5 text-right font-semibold ${tone(r.pnlCents)}`}>
                    {signedDollars(r.pnlCents)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Grid({ calibration }: { calibration: Calibration }) {
  const times = [...new Set(calibration.cells.map((c) => c.secsLeft))].sort((a, b) => b - a);
  const at = (secs: number, lo: number) =>
    calibration.cells.find((c) => c.secsLeft === secs && c.priceLo === lo) ?? null;
  return (
    <div className="glass-panel overflow-x-auto rounded-2xl p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <SubHead>
          The market&apos;s record · {calibration.windows.toLocaleString('en-US')} windows
        </SubHead>
        <p className="text-[11px] text-white/60">updated {hst(calibration.asOf)}</p>
      </div>
      <table className="mt-3 w-full min-w-[860px] border-separate border-spacing-1 text-center text-xs">
        <thead className="text-[10px] uppercase tracking-[0.12em] text-white/60">
          <tr>
            <th className="w-20 text-left font-medium">Time left</th>
            {BANDS.map((lo) => (
              <th key={lo} className="font-medium">
                {lo === 0 ? '1' : lo}–{lo + 9}¢
              </th>
            ))}
          </tr>
          <tr>
            <th />
            <th colSpan={3} className="font-medium text-vitae-magenta">
              ← reversals: the side the market has written off
            </th>
            <th colSpan={4} />
            <th colSpan={3} className="font-medium text-white/60">
              favourites →
            </th>
          </tr>
        </thead>
        <tbody>
          {times.map((secs) => (
            <tr key={secs}>
              <th className="text-left text-sm font-medium text-white/80">{secs / 60} min</th>
              {BANDS.map((lo) => {
                const c = at(secs, lo);
                if (!c)
                  return (
                    <td key={lo} className="rounded-md bg-white/[0.03] py-2 text-white/35">
                      —
                    </td>
                  );
                const signal = cellSignal(c);
                const box =
                  signal === 'edge'
                    ? 'bg-vitae-green/20 ring-1 ring-vitae-green/60'
                    : signal === 'trap'
                      ? 'bg-vitae-red/20 ring-1 ring-vitae-red/50'
                      : 'bg-white/[0.04]';
                return (
                  <td
                    key={lo}
                    className={`rounded-md px-1 py-1.5 ${box} ${signal === 'thin' ? 'opacity-45' : ''}`}
                    title={`${c.n} times · average ask ${c.avgAskCents.toFixed(1)}¢ · won ${c.winPct.toFixed(1)}%`}
                  >
                    <span className="block text-sm font-semibold text-white">
                      {c.winPct.toFixed(0)}%
                    </span>
                    <span
                      className={`block text-[10px] ${tone(signal === 'thin' ? null : c.evCents)}`}
                    >
                      {c.evCents >= 0 ? '+' : '−'}
                      {Math.abs(c.evCents).toFixed(1)}¢
                    </span>
                    <span className="block text-[9px] text-white/45">n {c.n}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 max-w-4xl text-[11px] leading-relaxed text-white/60">
        Each cell: how often a side asking that price, with that long left, went on to win; then the
        profit per contract from buying it at the ask after the fee. A fair market shows the win
        rate matching the price and a small minus. Green and red cells stand two standard errors
        clear of break-even on {CALIBRATION_MIN_SAMPLE}+ samples; faded cells are too thin to read.
        One reading per window per row, from the bot&apos;s own heartbeats.
      </p>
    </div>
  );
}

export default function PatternLab({ trades }: { trades: Trade[] }) {
  const [calibration, setCalibration] = useState<Calibration | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/patterns');
        const body = (await res.json()) as Calibration & { error?: string };
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        if (!cancelled) {
          setCalibration(body);
          setProblem('');
        }
      } catch (e) {
        if (!cancelled) setProblem(e instanceof Error ? e.message : 'Could not load the record.');
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const own = useMemo(
    () => trades.filter((t) => t.source === 'bot' && t.ticker?.startsWith('KXBTC15M')),
    [trades],
  );
  const edge = useMemo(() => edgeMath(own), [own]);
  const cuts = useMemo(() => breakdowns(own), [own]);
  const paper = useMemo(() => paperIdeas(trades), [trades]);
  const topPaper = useMemo(() => topPaperTrades(trades), [trades]);
  const byLead = useMemo(() => paperByLead(trades), [trades]);
  const lead = useMemo(() => leadSetupRecord(trades), [trades]);
  const notes = useMemo(
    () => findings(edge, cuts, calibration?.cells ?? []),
    [edge, cuts, calibration],
  );
  const verdict = VERDICTS[edge.verdict];
  const range = edge.winRateRange;
  const scale = (x: number | null) => `${Math.min(100, Math.max(0, (x ?? 0) * 100))}%`;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="glass-panel rounded-2xl p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <SubHead>Do the wins pay for the losses?</SubHead>
            <p className={`text-sm font-semibold uppercase tracking-[0.15em] ${verdict.className}`}>
              {edge.settled ? verdict.label : 'No trades yet'}
            </p>
          </div>
          <div className="mt-6" aria-hidden={edge.settled === 0}>
            <div className="relative h-3 rounded-full bg-white/10">
              {range && (
                <div
                  className="absolute inset-y-0 rounded-full bg-white/25"
                  style={{ left: scale(range.low), width: `${(range.high - range.low) * 100}%` }}
                />
              )}
              {edge.breakEvenWinRate != null && (
                <div
                  className="absolute -inset-y-2 w-0.5 bg-vitae-yellow"
                  style={{ left: scale(edge.breakEvenWinRate) }}
                />
              )}
              {edge.winRate != null && (
                <div
                  className={`absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-black ${edge.margin != null && edge.margin >= 0 ? 'bg-vitae-green' : 'bg-vitae-red'}`}
                  style={{ left: scale(edge.winRate) }}
                />
              )}
            </div>
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-white/60">
              <span>
                <span
                  className={
                    edge.margin != null && edge.margin >= 0 ? 'text-vitae-green' : 'text-vitae-red'
                  }
                >
                  ●
                </span>{' '}
                win rate {pct(edge.winRate, 1)}
              </span>
              <span>
                <span className="text-vitae-yellow">|</span> break-even{' '}
                {pct(edge.breakEvenWinRate, 1)}
              </span>
              {range && (
                <span>
                  <span className="text-white/40">▬</span> likely true rate {pct(range.low)}–
                  {pct(range.high)}
                </span>
              )}
            </div>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-4">
            <Stat
              label="Average win"
              value={edge.avgWinCents == null ? '—' : signedDollars(Math.round(edge.avgWinCents))}
              toneClass="text-vitae-green"
            />
            <Stat
              label="Average loss"
              value={
                edge.avgLossCents == null ? '—' : signedDollars(-Math.round(edge.avgLossCents))
              }
              toneClass="text-vitae-red"
            />
            <Stat
              label="Wins to cover a loss"
              value={edge.winsPerLoss == null ? '—' : edge.winsPerLoss.toFixed(1)}
            />
            <Stat
              label="Per trade"
              value={
                edge.expectancyCents == null ? '—' : signedDollars(Math.round(edge.expectancyCents))
              }
              sub={edge.settled ? `fees ${signedDollars(-edge.feesCents)} total` : undefined}
              toneClass={tone(edge.expectancyCents)}
            />
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-5">
          <SubHead>What the data says</SubHead>
          <ul className="mt-3 space-y-2.5 text-sm leading-relaxed text-white/80">
            {notes.map((f) => (
              <li key={f.text} className="flex gap-2.5">
                <span
                  className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${DOTS[f.tone]}`}
                  aria-hidden
                />
                {f.text}
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <BucketTable title="By price paid" rows={cuts.byPrice} />
        <BucketTable title="By entry time" rows={cuts.byEntry} />
        <BucketTable title="By direction" rows={cuts.bySide} />
        <BucketTable title="By BTC distance from strike" rows={cuts.byGap} />
        <BucketTable title="By time of day" rows={cuts.byHour} />
        <BucketTable title="By rule" rows={cuts.byRule} />
        <BucketTable title="Paper ideas (no real money, after fees)" rows={paper} />
      </div>
      <p className="text-[11px] text-white/60">
        “Needs” is the win rate that pays for the price and fee in that row. Red means the row is
        winning less often than it needs to.
      </p>

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="glass-panel rounded-2xl p-4">
          <SubHead>Top paper trades, after fees</SubHead>
          {topPaper.length === 0 ? (
            <p className="mt-3 text-sm text-white/60">No settled paper trades yet.</p>
          ) : (
            <table className="mt-2 w-full text-left text-sm">
              <thead className="text-[10px] uppercase tracking-[0.15em] text-white/60">
                <tr>
                  <th className="py-1.5 text-right font-medium">Made</th>
                  <th className="py-1.5 pl-3 font-medium">Idea</th>
                  <th className="py-1.5 pl-3 font-medium">Side</th>
                  <th className="py-1.5 pl-3 text-right font-medium">Bought at</th>
                  <th className="py-1.5 pl-3 text-right font-medium">BTC lead</th>
                  <th className="py-1.5 pl-3 text-right font-medium">Left</th>
                  <th className="py-1.5 pl-3 font-medium">When</th>
                </tr>
              </thead>
              <tbody>
                {topPaper.map((t) => (
                  <tr key={t.id} className="border-t border-white/10 text-white/80">
                    <td className={`py-1.5 text-right font-semibold ${tone(t.pnlCents)}`}>
                      {signedDollars(t.pnlCents)}
                    </td>
                    <td className="py-1.5 pl-3">{paperIdeaLabel(t.note)}</td>
                    <td
                      className={`py-1.5 pl-3 font-semibold ${t.side === 'yes' ? 'text-vitae-green' : 'text-vitae-red'}`}
                    >
                      {sideLabel(t.side, t.ticker)}
                    </td>
                    <td className="py-1.5 pl-3 text-right">{cents(t.priceCents)}</td>
                    <td className={`py-1.5 pl-3 text-right ${tone(leadFraction(t))}`}>
                      {signedPct(leadFraction(t), 2)}
                    </td>
                    <td className="py-1.5 pl-3 text-right text-white/60">
                      {t.secondsToClose == null ? '—' : mmss(t.secondsToClose)}
                    </td>
                    <td className="py-1.5 pl-3 text-white/60">{hst(t.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-3 text-[11px] text-white/60">
            BTC lead is how far BTC sat past the strike in the trade’s direction when it was bought.
          </p>
        </div>
        <div className="space-y-4">
          <BucketTable title="Paper trades by BTC lead at entry" rows={byLead} />
          <div className="glass-panel rounded-2xl p-4 text-sm leading-relaxed text-white/80">
            <SubHead>What the winners share</SubHead>
            <p className="mt-3">
              The big paper wins bought the leading side at 55–80¢ with 8 to 14 minutes left while
              BTC already sat 0.12% or more past the strike its way. The idea that fired mattered
              less than the lead: with it, the first paper trade a window and side went 15 of 15 on
              Dec 5–6; under it, 4 of 13.
            </p>
            <p className="mt-2">
              Lead setup so far:{' '}
              <span className="font-semibold text-white">
                {lead.trades
                  ? `${lead.wins} of ${lead.trades} won, ${signedDollars(lead.pnlCents)}`
                  : 'no trades yet'}
              </span>
              . The bot ran this setup on paper as the “lead” idea for twelve hours on Dec 6, buying
              the moment the edge formed and again every 30 seconds while it held. It went 408 of
              629 (65%) for −$258.63 while BTC ran from $43.6k to $47k: a 65% win rate at 70¢ loses
              after fees, and the repeat entries piled up in the 22 windows where BTC crossed back
              through the strike (−$496 of the loss). It was retired that evening, after the jump
              and momentum ideas that morning. No paper idea buys the 55–80¢ leader now.
            </p>
            <p className="mt-2">
              What replaced it, the “comeback” idea, came from a backtest of Coinbase one-minute
              candles against the 1,591 windows the bot quoted from Nov 2 to Dec 6. Every classic
              chart pattern lost on both halves of that data: momentum, breakouts, streaks, VWAP,
              trend and range fades are already in the Kalshi price. What was not priced was the
              trailing side. When a random walk at BTC’s realized volatility over the last 15
              minutes gives the 10–49¢ side 10¢ or more above its ask, with 2 to 10 minutes left,
              buying it at $5 a trade went 719 entries, 30% won, +$518 through Nov 23 and 298
              entries, 29% won, +$574 after, 13 of 20 days positive, both sides in profit. It wins
              three times in ten and pays four to one when it does.
            </p>
            <p className="mt-2">
              Tuned the same evening on the same split: it waits for BTC to turn back toward the
              strike over the last minute (with BTC still running away the trailing side won 26% and
              made a sixth of the money), and it sits out 22:00 to 23:59 UTC, which lost on both
              halves. With that it buys again every 15 seconds while the gap holds, at most eight
              times a side: 468 entries, 34% won, +$700 through Nov 23 and 206 entries, 35% won,
              +$851 after. Selling early to lift the win rate was tested and rejected: every
              take-profit level turned a profit into a loss through the second fee and the
              four-to-one payout given up.
            </p>
          </div>
        </div>
      </div>

      {calibration ? (
        <Grid calibration={calibration} />
      ) : (
        <p className="glass-panel rounded-2xl px-4 py-5 text-sm text-white/60">
          {problem
            ? `The market's record is not available: ${problem}`
            : 'Loading the market’s record…'}
        </p>
      )}
    </div>
  );
}
