'use client';

import { useEffect, useState } from 'react';
import type { VolumeBar, VolumeLevel, VolumeRange } from '@/lib/btc-volume';

const POLL_MS = 60_000;
const BAR = '#8c9bff';
const NOW = '#00ff00';
const RANGES: { key: VolumeRange; label: string }[] = [
  { key: '1h', label: '1h' },
  { key: '3h', label: '3h' },
  { key: '6h', label: '6h' },
  { key: '12h', label: '12h' },
  { key: '24h', label: '24h' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'year', label: 'Year' },
];
const LEVEL_TEXT: Record<VolumeLevel, string> = {
  high: 'High volume',
  normal: 'Normal volume',
  low: 'Low volume',
};
const LEVEL_TONE: Record<VolumeLevel, string> = {
  high: 'text-white',
  normal: 'text-white/70',
  low: 'text-white/50',
};

interface Payload {
  bars: VolumeBar[];
  total: number;
  source: string;
  level: { level: VolumeLevel; rank: number } | null;
}

const compact = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(2)}M`
    : n >= 1000
      ? `${(n / 1000).toFixed(1)}K`
      : n.toFixed(0);

export default function VolumePanel() {
  const [range, setRange] = useState<VolumeRange>('24h');
  const [data, setData] = useState<Payload | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let dead = false;
    setData(null);
    const load = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch(`/api/kalshirust/volume?range=${range}`);
        const body = (await res.json()) as Payload & { error?: string };
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        if (dead) return;
        setData(body);
        setProblem('');
      } catch (e) {
        if (!dead) setProblem(e instanceof Error ? e.message : 'Volume is unavailable');
      }
    };
    void load();
    const timer = window.setInterval(load, POLL_MS);
    return () => {
      dead = true;
      window.clearInterval(timer);
    };
  }, [range]);

  const bars = data?.bars ?? [];
  const max = Math.max(1, ...bars.map((b) => b.volume));
  const gap = bars.length > 60 ? 0.5 : 1;
  const width = 480;
  const height = 80;
  const slot = bars.length ? width / bars.length : width;
  return (
    <div className="w-full rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Volume period">
        {RANGES.map((r) => (
          <button
            key={r.key}
            type="button"
            aria-pressed={range === r.key}
            onClick={() => setRange(r.key)}
            className={`rounded-md px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] ${range === r.key ? 'bg-white/15 text-white' : 'text-white/55 hover:text-white'}`}
          >
            {r.label}
          </button>
        ))}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mt-2 h-20 w-full"
        role="img"
        aria-label={`Bitcoin volume over the last ${range}`}
      >
        {bars.map((b, i) => {
          const h = Math.max(1, (b.volume / max) * (height - 2));
          const partial = i === bars.length - 1;
          return (
            <rect
              key={b.t}
              x={i * slot + gap / 2}
              y={height - h}
              width={Math.max(0.5, slot - gap)}
              height={h}
              fill={partial ? NOW : BAR}
              opacity={partial ? 1 : 0.9}
            />
          );
        })}
      </svg>
      <div className="mt-1 flex items-baseline justify-between gap-2">
        <span className="text-white/60">{data ? `${compact(data.total)} BTC` : '…'}</span>
        {data?.level && (
          <span className={`font-semibold ${LEVEL_TONE[data.level.level]}`}>
            {LEVEL_TEXT[data.level.level]}
          </span>
        )}
      </div>
      <p className="mt-1 text-[10px] leading-snug text-white/40">
        {problem ? problem : `${data?.source ?? 'Coinbase BTC-USD'} · green block is still filling`}
      </p>
    </div>
  );
}
