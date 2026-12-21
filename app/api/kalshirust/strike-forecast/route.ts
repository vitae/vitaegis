import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { WINDOW_TICKER } from '@/lib/kalshirust';
import { strikeSummary } from '@/lib/kalshirust-strike';

export const dynamic = 'force-dynamic';

const KALSHI_HOST = process.env.KALSHI_PUBLIC_HOST ?? 'https://api.elections.kalshi.com';
const COLUMNS =
  'ticker, boundary_at, projected, sigma, band_lo, band_hi, official, error, secs_to_post';

const finite = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The last 50 projections against Kalshi's official strikes, newest first, with how they did. Public. */
export async function GET() {
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const { data, error } = await db
    .from('kalshirust_strike_forecasts')
    .select(COLUMNS)
    .order('boundary_at', { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const rows = data ?? [];
  return NextResponse.json(
    { rows, summary: strikeSummary(rows) },
    { headers: { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=30' } },
  );
}

/**
 * Logs one projection per market. The official strike is read from Kalshi here, never taken from
 * the browser, and the first row for a ticker wins.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const ticker = typeof body?.ticker === 'string' ? body.ticker : '';
  const projected = finite(body?.projected);
  const boundaryMs = finite(body?.boundaryMs);
  if (
    !WINDOW_TICKER.test(ticker) ||
    !ticker.startsWith('KXBTC15M-') ||
    projected == null ||
    boundaryMs == null
  ) {
    return NextResponse.json({ error: 'bad forecast' }, { status: 400 });
  }
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

  const res = await fetch(`${KALSHI_HOST}/trade-api/v2/markets/${encodeURIComponent(ticker)}`, {
    cache: 'no-store',
  }).catch(() => null);
  if (!res?.ok) return NextResponse.json({ error: 'Kalshi did not answer' }, { status: 502 });
  const market = (
    (await res.json().catch(() => null)) as { market?: { floor_strike?: number } } | null
  )?.market;
  const official = finite(market?.floor_strike);
  if (official == null || Math.abs(projected - official) > 2_000) {
    return NextResponse.json({ error: 'forecast does not match the market' }, { status: 422 });
  }

  const { error } = await db.from('kalshirust_strike_forecasts').upsert(
    {
      ticker,
      boundary_at: new Date(boundaryMs).toISOString(),
      projected,
      sigma: finite(body?.sigma),
      band_lo: finite(body?.lo),
      band_hi: finite(body?.hi),
      official,
      error: projected - official,
      secs_to_post: finite(body?.secsToPost),
    },
    { onConflict: 'ticker', ignoreDuplicates: true },
  );
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, official, error: projected - official });
}
