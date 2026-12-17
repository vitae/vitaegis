import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const TTL_MS = 5_000;
let cache: { at: number; body: unknown } | null = null;

/** The owner's own Kalshi app bets (orders placed outside the bot), newest first. Public, read only, cached 5 s. */
export async function GET(req: NextRequest) {
  const fresh = req.nextUrl.searchParams.has('fresh');
  const headers = fresh
    ? { 'Cache-Control': 'no-store' }
    : { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=30' };
  if (cache && Date.now() - cache.at < (fresh ? 300 : TTL_MS))
    return NextResponse.json(cache.body, { headers });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const { data: cfg } = await db
    .from('kalshirust_config')
    .select('shown_since')
    .eq('id', 1)
    .maybeSingle();
  let query = db
    .from('kalshirust_app_trades')
    .select(
      'order_id, placed_at, ticker, side, count, price_cents, fee_cents, settles_at, result, pnl_cents',
    )
    .order('placed_at', { ascending: false })
    .limit(30);
  if (cfg?.shown_since) query = query.gte('placed_at', cfg.shown_since);
  const { data, error } = await query;
  if (error) {
    if (cache) return NextResponse.json(cache.body, { headers });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  const body = { asOf: new Date().toISOString(), trades: data ?? [] };
  cache = { at: Date.now(), body };
  return NextResponse.json(body, { headers });
}
