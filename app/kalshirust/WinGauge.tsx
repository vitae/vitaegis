'use client';

// Win gauge: the bot's sigma score for the open window, the volatility state, the measured win chance of a leader that far
// ahead, the win-streak zone, and each recent window's score with its result. It describes the market; nothing trades on it.

import { useEffect, useState } from 'react';
import {
  needleAngle,
  type GaugeNow,
  type GaugeRecordRow,
  type VolState,
  type WindowScore,
} from '@/lib/kalshirust-gauge';
import { hst, mmss, pct, Stat, SubHead, Td, Th } from './ui';

const POLL_MS = 5_000;

interface GaugeData {
  now: GaugeNow | null;
  asOf: string | null;
  hours: number;
  volVsAverage: number | null;
  windows: WindowScore[];
  record: GaugeRecordRow[];
}

const VOL_TONE: Record<VolState, string> = {
  calm: 'text-vitae-green',
  normal: 'text-white',
  choppy: 'text-vitae-red',
};
const VOL_TEXT: Record<VolState, string> = { calm: 'Calm', normal: 'Normal', choppy: 'Choppy' };
const sideText = (s: 'yes' | 'no') => (s === 'yes' ? 'UP' : 'DOWN');
const tally = (t: { wins: number; losses: number }) =>
  t.wins + t.losses ? `${t.wins}–${t.losses}` : '—';

function Dial({ now }: { now: GaugeNow }) {
  const angle = needleAngle(now.win_chance);
  const tone = now.zone === 'trade' ? 'text-vitae-green' : 'text-white/70';
  return (
    <div className="glass-panel rounded-xl p-3 sm:p-4">
      <svg
        viewBox="0 0 200 118"
        className="mx-auto w-full max-w-xs"
        role="img"
        aria-label={`Win gauge: ${Math.round(now.win_chance * 100)}% for ${sideText(now.side)}, ${now.zone === 'trade' ? 'trade zone' : 'skip zone'}`}
      >
        <path
          d="M 20 100 A 80 80 0 0 1 180 100"
          fill="none"
          stroke="currentColor"
          strokeWidth="12"
          className="text-white/15"
        />
        <path
          d="M 156.6 43.4 A 80 80 0 0 1 180 100"
          fill="none"
          stroke="currentColor"
          strokeWidth="12"
          className="text-vitae-green/70"
        />
        <g transform={`rotate(${angle} 100 100)`} className={tone}>
          <line
            x1="100"
            y1="100"
            x2="100"
            y2="30"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </g>
        <circle cx="100" cy="100" r="5" fill="currentColor" className={tone} />
        <text x="20" y="114" textAnchor="middle" className="fill-white/50 text-[9px]">
          50%
        </text>
        <text x="100" y="12" textAnchor="middle" className="fill-white/50 text-[9px]">
          75%
        </text>
        <text x="180" y="114" textAnchor="middle" className="fill-white/50 text-[9px]">
          100%
        </text>
      </svg>
      <p className={`mt-1 text-center text-2xl font-semibold ${tone}`}>
        {Math.round(now.win_chance * 100)}% · {now.mult.toFixed(1)}x
      </p>
      <p className="mt-1 text-center text-xs text-white/60">
        {sideText(now.side)} leads · {now.zone === 'trade' ? 'TRADE ZONE' : 'SKIP ZONE'} ·{' '}
        {mmss(Math.max(0, now.secs_left))} left
      </p>
    </div>
  );
}

export default function WinGauge({ live = null }: { live?: GaugeNow | null }) {
  const [data, setData] = useState<GaugeData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/gauge');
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
  const now = live ?? data.now;

  return (
    <div className="space-y-4">
      {now ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Dial now={now} />
          <div className="grid grid-cols-2 gap-3">
            <Stat
              label="Sigma score"
              value={now.sigma.toFixed(2)}
              toneClass={now.zone === 'trade' ? 'text-vitae-green' : 'text-white'}
              sub={`Forecast needs ${now.gate.toFixed(2)}`}
            />
            <Stat
              label="Win odds"
              value={`${now.mult.toFixed(1)}x`}
              sub="wins per loss, 10x at most"
            />
            <Stat
              label="Volatility"
              value={VOL_TEXT[now.vol_state]}
              toneClass={VOL_TONE[now.vol_state]}
              sub={
                data.volVsAverage == null
                  ? `5 min at ${now.vol_ratio.toFixed(2)}x the hour`
                  : `${data.volVsAverage.toFixed(1)}x its ${data.hours} h average`
              }
            />
            <Stat
              label="Win streak"
              value={now.streak_zone ? 'IN ZONE' : `${now.streak} in a row`}
              toneClass={now.streak_zone ? 'text-vitae-green' : 'text-white'}
              sub={
                now.streak_zone
                  ? `${now.streak} Forecast wins in a row, calm market`
                  : 'zone: 2+ wins in a row and calm'
              }
            />
          </div>
        </div>
      ) : (
        <p className="text-sm text-white/60">
          No live reading: the bot is between windows, just restarted, or stopped.
        </p>
      )}

      <div>
        <SubHead>Sigma score by window</SubHead>
        <p className="mt-1 text-xs text-white/60">
          The leading side&apos;s furthest reading while Forecast may buy (14 to 6:45 minutes left).
          Result is whether that side won.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-white/60">
              <tr>
                <Th>Closed</Th>
                <Th right>Sigma</Th>
                <Th>Side</Th>
                <Th>Volatility</Th>
                <Th right>Chance</Th>
                <Th>Result</Th>
                <Th right>Real</Th>
                <Th right>Paper</Th>
              </tr>
            </thead>
            <tbody>
              {data.windows.map((w) => (
                <tr key={w.close_time} className="border-t border-white/5">
                  <Td className="text-white/60">{hst(w.close_time)}</Td>
                  <Td right className={w.zone === 'trade' ? 'text-vitae-green' : 'text-white/80'}>
                    {w.sigma_peak.toFixed(2)}
                    {w.streak_zone ? ' ★' : ''}
                  </Td>
                  <Td>{sideText(w.side)}</Td>
                  <Td className={VOL_TONE[w.vol_state]}>{VOL_TEXT[w.vol_state]}</Td>
                  <Td right>{pct(w.win_chance)}</Td>
                  <Td
                    className={
                      w.leaderWon == null
                        ? 'text-white/50'
                        : w.leaderWon
                          ? 'text-vitae-green'
                          : 'text-vitae-red'
                    }
                  >
                    {w.leaderWon == null ? '…' : w.leaderWon ? 'Held' : 'Flipped'}
                  </Td>
                  <Td right>{tally(w.live)}</Td>
                  <Td right>{tally(w.paper)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-white/50">★ win-streak zone at that reading.</p>
      </div>

      <div>
        <SubHead>Do the labels hold? (last {data.hours} hours)</SubHead>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-white/60">
              <tr>
                <Th>Label</Th>
                <Th right>Windows</Th>
                <Th right>Leader held</Th>
                <Th right>Our bets won–lost</Th>
              </tr>
            </thead>
            <tbody>
              {data.record.map((r) => (
                <tr key={r.label} className="border-t border-white/5">
                  <Td>{r.label}</Td>
                  <Td right>{r.windows}</Td>
                  <Td right>
                    {r.leaderSettled
                      ? `${r.leaderWins} of ${r.leaderSettled} (${pct(r.leaderWins / r.leaderSettled)})`
                      : '—'}
                  </Td>
                  <Td right>{tally(r.bets)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
