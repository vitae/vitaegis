'use client';

// The bot's up/down call every minute from the window's start until 5 minutes are left, in every
// window whether or not it trades, scored against how the window settled.

import { useEffect, useMemo, useState } from 'react';
import {
  botCall,
  CALL_LAST_MIN,
  CALL_MINUTES,
  lockedFrom,
  outcome,
  scoreByMinute,
  type Direction,
  type PredictionWindow,
} from '@/lib/kalshirust-predictions';
import { clock, hst, Paper, pct, Stat, SubHead } from './ui';

const REFRESH_MS = 30_000;
const DAY_MS = 24 * 3600_000;
const RECENT = 16;

const arrow = (d: Direction | null) => (d === 'up' ? '▲' : d === 'down' ? '▼' : '·');

const pctTone = (x: number | null) =>
  x == null
    ? 'text-white/60'
    : x >= 0.7
      ? 'text-vitae-green'
      : x >= 0.55
        ? 'text-white'
        : 'text-vitae-red';

export default function Predictions() {
  const [windows, setWindows] = useState<PredictionWindow[] | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/predictions');
        const body = (await res.json()) as {
          windows: PredictionWindow[];
          asOf: string;
          error?: string;
        };
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        if (!cancelled) {
          setWindows(body.windows);
          setAsOf(body.asOf);
          setProblem('');
        }
      } catch (e) {
        if (!cancelled) setProblem(e instanceof Error ? e.message : 'Could not load the calls.');
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const since = asOf ? Date.parse(asOf) - DAY_MS : 0;
  const all = useMemo(() => (windows ? scoreByMinute(windows) : []), [windows]);
  const day = useMemo(() => (windows ? scoreByMinute(windows, since) : []), [windows, since]);
  const settled = useMemo(() => (windows ?? []).filter((w) => outcome(w)), [windows]);
  const recent = (windows ?? []).slice(0, RECENT);

  if (problem) return <p className="text-sm text-vitae-red">{problem}</p>;
  if (!windows) return <p className="text-sm text-white/60">Loading the calls…</p>;

  const at = (rows: typeof all, mins: number) => rows.find((r) => r.mins === mins) ?? null;
  const day10 = at(day, 10);
  const day5 = at(day, CALL_LAST_MIN);
  const all5 = at(all, CALL_LAST_MIN);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label="Right at 10 min left · 24 h"
          value={pct(day10?.botPct ?? null)}
          toneClass={pctTone(day10?.botPct ?? null)}
          sub={day10 ? `${day10.botRight} of ${day10.windows} windows` : undefined}
        />
        <Stat
          label="Right at 5 min left · 24 h"
          value={pct(day5?.botPct ?? null)}
          toneClass={pctTone(day5?.botPct ?? null)}
          sub={day5 ? `${day5.botRight} of ${day5.windows} windows` : undefined}
        />
        <Stat
          label="Right at 5 min left · 7 days"
          value={pct(all5?.botPct ?? null)}
          toneClass={pctTone(all5?.botPct ?? null)}
          sub={all5 ? `market favourite ${pct(all5.marketPct)}` : undefined}
        />
        <Stat
          label="Windows scored"
          value={settled.length.toLocaleString('en-US')}
          sub="7 days, every window"
        />
      </div>

      <div className="glass-panel overflow-x-auto rounded-2xl p-4">
        <SubHead>How often the call was right, by time left</SubHead>
        <table className="mt-2 w-full min-w-[620px] text-left text-sm">
          <thead className="text-[10px] uppercase tracking-[0.15em] text-white/60">
            <tr>
              <th className="py-1.5 font-medium">Time left</th>
              <th className="py-1.5 text-right font-medium">Bot · 24 h</th>
              <th className="py-1.5 text-right font-medium">Bot · 7 days</th>
              <th className="py-1.5 text-right font-medium">Market favourite · 7 days</th>
              <th className="py-1.5 text-right font-medium">Chart model · 7 days</th>
              <th className="py-1.5 text-right font-medium">Windows</th>
            </tr>
          </thead>
          <tbody>
            {all.map((r) => {
              const d = at(day, r.mins);
              return (
                <tr key={r.mins} className="border-t border-white/10 text-white/80">
                  <td className="py-1.5">{r.mins} min</td>
                  <td className={`py-1.5 text-right ${pctTone(d?.botPct ?? null)}`}>
                    {pct(d?.botPct ?? null, 1)}
                  </td>
                  <td className={`py-1.5 text-right font-semibold ${pctTone(r.botPct)}`}>
                    {pct(r.botPct, 1)}
                  </td>
                  <td className="py-1.5 text-right text-white/60">{pct(r.marketPct, 1)}</td>
                  <td
                    className={`py-1.5 text-right ${pctTone(r.chartPct)}`}
                    title={r.chartWindows ? `${r.chartRight} of ${r.chartWindows}` : undefined}
                  >
                    {pct(r.chartPct, 1)}
                  </td>
                  <td className="py-1.5 text-right text-white/60">{r.windows}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="glass-panel overflow-x-auto rounded-2xl p-4">
        <SubHead>Last {RECENT} windows · the call each minute</SubHead>
        <table className="mt-2 w-full min-w-[640px] border-separate border-spacing-1 text-center text-sm">
          <thead className="text-[10px] uppercase tracking-[0.12em] text-white/60">
            <tr>
              <th className="text-left font-medium">Closes</th>
              {CALL_MINUTES.map((m) => (
                <th key={m} className="font-medium">
                  {m}m
                </th>
              ))}
              <th className="font-medium">Result</th>
              <th className="font-medium">Right from</th>
            </tr>
          </thead>
          <tbody>
            {recent.map((w) => {
              const truth = outcome(w);
              const locked = lockedFrom(w);
              return (
                <tr key={w.ticker}>
                  <td className="whitespace-nowrap text-left text-white/80">
                    {w.closeTime ? clock(Date.parse(w.closeTime)) : '—'}
                  </td>
                  {CALL_MINUTES.map((m) => {
                    const c = w.calls[m];
                    const call = botCall(c);
                    const box = !call
                      ? 'bg-white/[0.03] text-white/35'
                      : !truth
                        ? 'bg-white/[0.06] text-white'
                        : call === truth
                          ? 'bg-vitae-green/20 text-vitae-green'
                          : 'bg-vitae-red/20 text-vitae-red';
                    return (
                      <td
                        key={m}
                        className={`rounded-md py-1 ${box}`}
                        title={c?.p != null ? `${m} min left · bot ${pct(c.p)} up` : undefined}
                      >
                        {arrow(call)}
                      </td>
                    );
                  })}
                  <td className="whitespace-nowrap font-semibold text-white">
                    {truth ? `${arrow(truth)} ${truth.toUpperCase()}` : 'open'}
                  </td>
                  <td className="whitespace-nowrap text-white/60">
                    {truth ? (locked != null ? `${locked} min` : 'missed') : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-3 max-w-4xl text-[11px] leading-relaxed text-white/60">
          The call is the bot&apos;s own chance that BTC closes at or above the strike, read from
          its heartbeat nearest each whole minute from 14 to {CALL_LAST_MIN} minutes left: over 50%
          is UP, under is DOWN. It is recorded in every window, live, <Paper /> or no trade. Nothing
          after {CALL_LAST_MIN} minutes left is scored, so late, near-certain calls do not pad the
          number. The market favourite is the side Kalshi&apos;s mid price leans to at the same
          moment, the bar the bot has to beat. The chart model calls from BTC&apos;s chart alone,
          with no Kalshi price in it; the gap rule bets when it rates a side 8¢ or more above the
          price. &ldquo;Right from&rdquo; is the earliest minute from which every call through{' '}
          {CALL_LAST_MIN} minutes was right. Updated {hst(asOf)}.
        </p>
      </div>
    </div>
  );
}
