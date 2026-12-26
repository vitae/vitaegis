export type VolumeRange = '1h' | '3h' | '6h' | '12h' | '24h' | 'week' | 'month' | 'year';

export interface VolumeSpec {
  spanSec: number;
  granularity: 60 | 300 | 900 | 3600 | 21600 | 86400;
  bucketSec: number;
  ttlMs: number;
}

export const VOLUME_RANGES: Record<VolumeRange, VolumeSpec> = {
  '1h': { spanSec: 3600, granularity: 60, bucketSec: 60, ttlMs: 30_000 },
  '3h': { spanSec: 3 * 3600, granularity: 60, bucketSec: 180, ttlMs: 30_000 },
  '6h': { spanSec: 6 * 3600, granularity: 300, bucketSec: 300, ttlMs: 60_000 },
  '12h': { spanSec: 12 * 3600, granularity: 900, bucketSec: 900, ttlMs: 60_000 },
  '24h': { spanSec: 24 * 3600, granularity: 900, bucketSec: 1800, ttlMs: 60_000 },
  week: { spanSec: 7 * 86400, granularity: 3600, bucketSec: 4 * 3600, ttlMs: 300_000 },
  month: { spanSec: 30 * 86400, granularity: 86400, bucketSec: 86400, ttlMs: 900_000 },
  year: { spanSec: 364 * 86400, granularity: 86400, bucketSec: 7 * 86400, ttlMs: 3_600_000 },
};

export interface VolumeBar {
  t: number;
  volume: number;
}

export type VolumeLevel = 'high' | 'normal' | 'low';

/** Coinbase candle rows are [time, low, high, open, close, volume] in seconds; this sums them into fixed buckets, oldest first. */
export function bucketVolume(
  candles: number[][],
  bucketSec: number,
  startSec: number,
  endSec: number,
): VolumeBar[] {
  const first = Math.floor(startSec / bucketSec) * bucketSec;
  const last = Math.floor(endSec / bucketSec) * bucketSec;
  const sums = new Map<number, number>();
  for (let t = first; t <= last; t += bucketSec) sums.set(t, 0);
  for (const c of candles) {
    const key = Math.floor(c[0] / bucketSec) * bucketSec;
    if (sums.has(key)) sums.set(key, (sums.get(key) ?? 0) + (Number(c[5]) || 0));
  }
  return [...sums.entries()].sort((a, b) => a[0] - b[0]).map(([t, volume]) => ({ t, volume }));
}

/** How the last finished bar ranks against the bars before it: the top fifth is high, the bottom fifth low. */
export function volumeLevel(bars: VolumeBar[]): { level: VolumeLevel; rank: number } | null {
  const done = bars.slice(0, -1);
  if (done.length < 5) return null;
  const now = done[done.length - 1].volume;
  const rank = done.filter((b) => b.volume <= now).length / done.length;
  return { level: rank >= 0.8 ? 'high' : rank <= 0.2 ? 'low' : 'normal', rank };
}
