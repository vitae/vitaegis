import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { summarize, type KalshirustEvent } from '@/lib/kalshirust';
import { RISK_ORDER_PREFIX } from '@/lib/kalshirust-risk';

export const dynamic = 'force-dynamic';

const TTL_MS = 5_000;
const ROWS = 1000;
let cache: { at: number; body: unknown } | null = null;

/** The Risk account's paper bets (client order ids risk-*) as trades, open ones included, for the HUD's trade table. Public, read only. */
export async function GET() {
  const headers = { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=30' };
  if (cache && Date.now() - cache.at < TTL_MS) return NextResponse.json(cache.body, { headers });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

  const config = await db.from('kalshirust_config').select('shown_since').eq('id', 1).maybeSingle();
  const since = (config.data as { shown_since?: string | null } | null)?.shown_since ?? null;
  const rows = await db
    .from('kalshirust_events')
    .select('*')
    .in('kind', ['signal', 'settle'])
    .eq('source', 'shadow')
    .like('client_order_id', `${RISK_ORDER_PREFIX}%`)
    .gte('created_at', since ?? '1970-01-01T00:00:00Z')
    .order('created_at', { ascending: false })
    .limit(ROWS);
  if (rows.error)
    return NextResponse.json(
      { error: rows.error.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );

  const body = {
    trades: summarize((rows.data ?? []) as KalshirustEvent[]).trades.filter((t) => !t.live),
  };
  cache = { at: Date.now(), body };
  return NextResponse.json(body, { headers });
}
