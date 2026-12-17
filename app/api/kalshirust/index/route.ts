import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const BRTI_URL = 'https://kalshi-public-docs.s3.amazonaws.com/external/crypto/btc_history.json';

/** Kalshi's own BTC index feed: the last 60 one-second prints and the 60-second average that
 *  settles each window. Read fresh on every call; it is the line Kalshi's chart draws. */
export async function GET() {
  try {
    const res = await fetch(`${BRTI_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) return NextResponse.json({ error: `Kalshi ${res.status}` }, { status: 502 });
    const v = (await res.json()) as {
      timeseries_adjusted?: unknown;
      timeseries?: unknown;
      maturity_ts_ms?: unknown;
    };
    const nums = (a: unknown) =>
      Array.isArray(a) ? a.filter((x): x is number => typeof x === 'number') : [];
    const prints = nums(v.timeseries_adjusted);
    const avg = nums(v.timeseries);
    const asOf = Number(v.maturity_ts_ms);
    if (!prints.length || !Number.isFinite(asOf)) {
      return NextResponse.json({ error: 'unexpected feed shape' }, { status: 502 });
    }
    return NextResponse.json(
      { asOf, prints, avg: avg[avg.length - 1] ?? null },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Kalshi did not answer' },
      { status: 502 },
    );
  }
}
