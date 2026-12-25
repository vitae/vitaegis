import { NextRequest, NextResponse } from 'next/server';
import { VOLUME_RANGES, bucketVolume, volumeLevel, type VolumeRange } from '@/lib/btc-volume';

export const dynamic = 'force-dynamic';

const SOURCE = 'Coinbase BTC-USD';
const CHUNK_CANDLES = 300;
const cache = new Map<string, { at: number; body: unknown }>();

async function candles(granularity: number, startSec: number, endSec: number) {
  const rows: number[][] = [];
  const step = granularity * CHUNK_CANDLES;
  for (let from = startSec; from < endSec; from += step) {
    const to = Math.min(from + step, endSec);
    const url = `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=${granularity}&start=${new Date(from * 1000).toISOString()}&end=${new Date(to * 1000).toISOString()}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'vitaegis-hud' }, cache: 'no-store' });
    if (!res.ok) throw new Error(`Coinbase candles ${res.status}`);
    rows.push(...((await res.json()) as number[][]));
  }
  return rows;
}

/** BTC-USD traded volume in fixed slices over a range, from Coinbase candles. Public, read only, cached per range. */
export async function GET(req: NextRequest) {
  const asked = req.nextUrl.searchParams.get('range') ?? '24h';
  const range = (asked in VOLUME_RANGES ? asked : '24h') as VolumeRange;
  const spec = VOLUME_RANGES[range];
  const headers = {
    'Cache-Control': `public, s-maxage=${Math.round(spec.ttlMs / 1000)}, stale-while-revalidate=${Math.round(spec.ttlMs / 500)}`,
  };
  const hit = cache.get(range);
  if (hit && Date.now() - hit.at < spec.ttlMs) return NextResponse.json(hit.body, { headers });
  try {
    const endSec = Math.floor(Date.now() / 1000);
    const startSec = endSec - spec.spanSec;
    const rows = await candles(spec.granularity, startSec, endSec);
    const bars = bucketVolume(rows, spec.bucketSec, startSec, endSec);
    const body = {
      range,
      source: SOURCE,
      unit: 'BTC',
      bucketSec: spec.bucketSec,
      bars,
      total: bars.reduce((a, b) => a + b.volume, 0),
      level: volumeLevel(bars),
    };
    cache.set(range, { at: Date.now(), body });
    return NextResponse.json(body, { headers });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Volume is unavailable' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
