'use client';

// Calm vs choppy gauge: BTC's strike crosses per window over the last hour against the 7-day normal, and how the
// bot's bets did under each label so far. It describes the market; no rule or stake reads it.

import { useEffect, useState } from 'react';
import { CALM_MAX, CHOPPY_MIN, type ChopLabel, type ChopSummary } from '@/lib/kalshirust-chop';
import { hst, pct, Stat, SubHead, Td, Th, tone, usd } from './ui';

const POLL_MS = 60_000;

const LABEL_TONE: Record<ChopLabel, string> = {
  calm: 'text-vitae-green',
  normal: 'text-white',
  choppy: 'text-vitae-red',
};
const LABEL_TEXT: Record<ChopLabel, string> = { calm: 'Calm', normal: 'Normal', choppy: 'Choppy' };

export default function Calm() {
  const [data, setData] = useState<
    (ChopSummary & { asOf: string; days: number; scoreHours: number }) | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/chop');
        const body = await res.json();
        if (!alive) return;
        if (!res.ok) setError(body.error ?? `HTTP ${res.status}`);
        else {
          setData(body);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    };
    load();
    const id = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (error) return <p className="text-sm text-vitae-red">{error}</p>;
  if (!data) return <p className="text-sm text-white/60">Loading…</p>;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label="Right now"
          value={data.label ? LABEL_TEXT[data.label] : '—'}
          toneClass={data.label ? LABEL_TONE[data.label] : 'text-white/60'}
          sub={
            data.hourAvg == null
              ? 'needs the last 4 windows'
              : `${data.hourAvg.toFixed(2)} crosses a window, last hour`
          }
        />
        <Stat
          label="Normal"
          value={data.normalAvg == null ? '—' : data.normalAvg.toFixed(2)}
          sub={`crosses a window, last ${data.days} days`}
        />
        <Stat
          label="Bands"
          value={`≤${CALM_MAX} · ≥${CHOPPY_MIN}`}
          sub="calm at or under, choppy at or over"
        />
      </div>

      <div>
        <SubHead>Trend signal for fitted bets</SubHead>
        <p className="mt-1 text-xs text-white/60">
          BTC&apos;s move over the last 3 windows. A fitted bet on the same side reads High. Before
          Dec 13 those won 84% against 77% for bets against the trend; after, 100% against 93%. A
          small edge, tracked here; not advice on how much to bet.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Stat
            label="Last 45 min"
            value={
              data.trendDollars == null
                ? '—'
                : `${data.trendDollars >= 0 ? '+' : '−'}$${Math.abs(Math.round(data.trendDollars))}`
            }
            toneClass={tone(data.trendDollars)}
            sub={
              data.trendDollars == null
                ? 'needs the last 3 windows'
                : `High for ${data.trendDollars >= 0 ? 'UP' : 'DOWN'} bets, Normal for ${data.trendDollars >= 0 ? 'DOWN' : 'UP'}`
            }
          />
          {data.trendRecord.map((r) => (
            <Stat
              key={String(r.withTrend)}
              label={r.withTrend ? 'High (with trend)' : 'Normal (against)'}
              value={`${r.wins} of ${r.bets}`}
              toneClass={tone(r.pnlCents)}
              sub={`${(r.pnlCents >= 0 ? '+' : '−') + usd(Math.abs(r.pnlCents) / 100)} · fitted, last ${data.days} days`}
            />
          ))}
        </div>
      </div>

      <div>
        <SubHead>Last 12 windows</SubHead>
        <ol className="mt-2 flex flex-wrap gap-1.5 text-xs">
          {data.recent.map((w) => (
            <li
              key={w.close_time}
              title={`closed ${hst(w.close_time)}: ${w.crosses} strike crosses`}
              className={`rounded border px-2 py-1 ${w.crosses >= 2 ? 'border-vitae-red/50 text-vitae-red' : 'border-white/20 text-white/80'}`}
            >
              <span className="text-white/50">{hst(w.close_time)}</span> {w.crosses}
            </li>
          ))}
        </ol>
      </div>

      <div>
        <SubHead>
          How the bot&apos;s bets did under each label (last {data.scoreHours} hours)
        </SubHead>
        <p className="mt-1 text-xs text-white/60">
          Each bet takes the label of the hour before its window. Manual bets are left out. This is
          the check on whether calm stretches really are easier to call; so far they have not been.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-white/60">
              <tr>
                <Th>Account</Th>
                <Th>Label</Th>
                <Th right>Bets</Th>
                <Th right>Won</Th>
                <Th right>Profit / loss</Th>
                <Th right>Per $1</Th>
              </tr>
            </thead>
            <tbody>
              {data.score.map((r) => (
                <tr key={`${r.account}-${r.label}`} className="border-t border-white/5">
                  <Td className={r.account === 'live' ? 'text-vitae-green' : 'text-vitae-cyan'}>
                    {r.account === 'live' ? 'Live' : 'Paper'}
                  </Td>
                  <Td className={LABEL_TONE[r.label]}>{LABEL_TEXT[r.label]}</Td>
                  <Td right>{r.bets}</Td>
                  <Td right>{pct(r.bets ? r.wins / r.bets : null)}</Td>
                  <Td right className={tone(r.pnlCents)}>
                    {(r.pnlCents >= 0 ? '+' : '−') + usd(Math.abs(r.pnlCents) / 100)}
                  </Td>
                  <Td right className={tone(r.pnlCents)}>
                    {r.costCents
                      ? `${r.pnlCents >= 0 ? '+' : '−'}${Math.round(Math.abs(r.pnlCents / r.costCents) * 100)}¢`
                      : '—'}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
