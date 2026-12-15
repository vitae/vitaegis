import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { chopSummary, type ChopBet, type ChopWindow, type TrendBet } from '@/lib/kalshirust-chop';

export const dynamic = 'force-dynamic';

const TTL_MS = 60_000;
const DAYS = 7;
const SCORE_HOURS = 6;
let cache: { at: number; body: unknown } | null = null;

/** Calm vs choppy gauge: strike crosses per window over the last hour against the 7-day normal, and how the bot's
 * live bets (manual bets excluded) and paper-account bets did under each label over the last SCORE_HOURS hours. Public, read only, cached 60 s. */
export async function GET() {
  const headers = { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120' };
  if (cache && Date.now() - cache.at < TTL_MS) return NextResponse.json(cache.body, { headers });

  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  await db.rpc('kalshirust_chop_refresh', { p_days: DAYS + 1 });
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();

  const windows: ChopWindow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('kalshirust_window_chop')
      .select('close_time, crosses, open_spot, close_spot')
      .gte('close_time', since)
      .order('close_time', { ascending: true })
      .range(from, from + 999);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    windows.push(...((data ?? []) as ChopWindow[]));
    if (!data || data.length < 1000) break;
  }

  const scoreSince = new Date(Date.now() - SCORE_HOURS * 3_600_000).toISOString();
  const bets: ChopBet[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('kalshirust_events')
      .select('close_time, source, client_order_id, pnl_cents, cost_cents')
      .eq('kind', 'settle')
      .gte('created_at', scoreSince)
      .or('source.eq.bot,client_order_id.like.sim-%')
      .not('pnl_cents', 'is', null)
      .order('created_at', { ascending: true })
      .range(from, from + 999);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    for (const r of data ?? []) {
      if (!r.close_time) continue;
      bets.push({
        close_time: r.close_time,
        account: r.source === 'bot' ? 'live' : 'paper',
        won: r.pnl_cents > 0,
        pnl_cents: r.pnl_cents,
        cost_cents: r.cost_cents ?? 0,
      });
    }
    if (!data || data.length < 1000) break;
  }

  const trendBets: TrendBet[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('kalshirust_events')
      .select('close_time, side, pnl_cents, cost_cents')
      .eq('kind', 'settle')
      .gte('created_at', since)
      .like('message', 'paper fitted |%')
      .not('pnl_cents', 'is', null)
      .order('created_at', { ascending: true })
      .range(from, from + 999);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    for (const r of data ?? []) {
      if (!r.close_time || (r.side !== 'yes' && r.side !== 'no')) continue;
      trendBets.push({
        close_time: r.close_time,
        side: r.side,
        won: r.pnl_cents > 0,
        pnl_cents: r.pnl_cents,
        cost_cents: r.cost_cents ?? 0,
      });
    }
    if (!data || data.length < 1000) break;
  }

  const body = {
    asOf: new Date().toISOString(),
    days: DAYS,
    scoreHours: SCORE_HOURS,
    ...chopSummary(windows, bets, Date.now(), trendBets),
  };
  cache = { at: Date.now(), body };
  return NextResponse.json(body, { headers });
}
