import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { reviewSummary, type TradeReview } from '@/lib/kalshirust-reviews';

export const dynamic = 'force-dynamic';

const TTL_MS = 60_000;
const MAX_DAYS = 30;
const cache = new Map<number, { at: number; body: unknown }>();

/** Hermes's loss review: every settled bot trade (live, the $1,000 paper account, and the paper rules' research
 * records) with the chart at entry, what BTC did afterwards, and a cause for each loss. Public, read only, cached 60 s. */
export async function GET(req: Request) {
  const headers = { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120' };
  const asked = Number(new URL(req.url).searchParams.get('days') ?? 14);
  const days = Math.min(MAX_DAYS, Math.max(1, Number.isFinite(asked) ? Math.round(asked) : 14));
  const hit = cache.get(days);
  if (hit && Date.now() - hit.at < TTL_MS) return NextResponse.json(hit.body, { headers });

  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  await db.rpc('kalshirust_review_refresh', { p_days: MAX_DAYS });
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const rows: TradeReview[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('kalshirust_trade_reviews')
      .select('*')
      .gte('entry_at', since)
      .order('entry_at', { ascending: true })
      .range(from, from + 999);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    rows.push(...((data ?? []) as TradeReview[]));
    if (!data || data.length < 1000) break;
  }
  const body = { days, asOf: new Date().toISOString(), summary: reviewSummary(rows), trades: rows };
  cache.set(days, { at: Date.now(), body });
  return NextResponse.json(body, { headers });
}
