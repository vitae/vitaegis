import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const HOST = process.env.KALSHI_PUBLIC_HOST ?? 'https://api.elections.kalshi.com';
const SERIES = process.env.KALSHI_SERIES ?? 'KXBTC15M';

interface Row {
  ticker: string;
  close_time?: string;
  floor_strike?: number;
  cap_strike?: number;
}

/** Public, read-only: the open Kalshi 15-minute Bitcoin market closing soonest, with its strike. */
export async function GET() {
  try {
    const res = await fetch(
      `${HOST}/trade-api/v2/markets?series_ticker=${SERIES}&status=open&limit=20`,
      { next: { revalidate: 5 } },
    );
    if (!res.ok) throw new Error(`kalshi ${res.status}`);
    const body = (await res.json()) as { markets?: Row[] };
    const now = Date.now();
    const m = (body.markets ?? [])
      .filter((r) => r.close_time && Date.parse(r.close_time) > now)
      .sort((a, b) => Date.parse(a.close_time!) - Date.parse(b.close_time!))[0];
    return NextResponse.json(
      {
        ticker: m?.ticker ?? null,
        strike: m ? (m.floor_strike ?? m.cap_strike ?? null) : null,
        closeTime: m?.close_time ?? null,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return NextResponse.json({ ticker: null, strike: null, closeTime: null }, { status: 502 });
  }
}
