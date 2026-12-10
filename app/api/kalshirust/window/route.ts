import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { WINDOW_TICKER, windowPoints, type KalshirustEvent } from '@/lib/kalshirust';

export const dynamic = 'force-dynamic';

/** The bot's heartbeats for one market, oldest first: what a trade's charts on /kalshirust draw. Public. */
export async function GET(req: NextRequest) {
  const ticker = req.nextUrl.searchParams.get('ticker') ?? '';
  if (!WINDOW_TICKER.test(ticker)) {
    return NextResponse.json({ error: 'ticker is not a Kalshi market' }, { status: 400 });
  }
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

  const { data, error } = await db
    .from('kalshirust_events')
    .select('created_at, seconds_to_close, yes_bid_cents, yes_ask_cents, spot, strike')
    .eq('kind', 'status')
    .eq('source', 'bot')
    .eq('ticker', ticker)
    .order('created_at', { ascending: true })
    .limit(300);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json(
    { ticker, points: windowPoints((data ?? []) as Partial<KalshirustEvent>[]) },
    { headers: { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=30' } },
  );
}
