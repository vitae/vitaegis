import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const TTL_MS = 15_000;
let cache: { at: number; body: unknown } | null = null;

/** Paper bets on Kalshi's other Bitcoin markets for /kalshirust. Public, read only, cached 15 s. Places no orders. */
export async function GET(req: NextRequest) {
  const fresh = req.nextUrl.searchParams.has('fresh');
  const headers = fresh
    ? { 'Cache-Control': 'no-store' }
    : { 'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=60' };
  if (cache && Date.now() - cache.at < (fresh ? 300 : TTL_MS))
    return NextResponse.json(cache.body, { headers });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const { data, error } = await db
    .from('kalshirust_other_paper')
    .select(
      'id, placed_at, market, ticker, pick, price_cents, contracts, if_win_cents, if_lose_cents, settles_at, result, pnl_cents, settled_at, note',
    )
    .order('placed_at', { ascending: false })
    .order('id', { ascending: true })
    .limit(200);
  if (error) {
    if (cache) return NextResponse.json(cache.body, { headers });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  const body = { asOf: new Date().toISOString(), bets: data ?? [] };
  cache = { at: Date.now(), body };
  return NextResponse.json(body, { headers });
}
