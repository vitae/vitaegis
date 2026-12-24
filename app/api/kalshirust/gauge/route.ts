import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import {
  gaugeRecord,
  scoreWindows,
  volVsAverage,
  type GaugeBet,
  type GaugeNow,
  type WindowScoreRow,
} from '@/lib/kalshirust-gauge';

export const dynamic = 'force-dynamic';

const TTL_MS = 5_000;
const HOURS = 24;
const RECENT = 16;
let cache: { at: number; body: unknown } | null = null;

/** Win gauge: the bot's live reading for the open window, the last windows' sigma scores with their results, and the
 * record by label over the last HOURS hours. Public, read only, cached 5 s. */
export async function GET() {
  const headers = { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=15' };
  if (cache && Date.now() - cache.at < TTL_MS) return NextResponse.json(cache.body, { headers });

  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const since = new Date(Date.now() - HOURS * 3_600_000).toISOString();
  const [config, scores, settles] = await Promise.all([
    db.from('kalshirust_config').select('live_status').eq('id', 1).maybeSingle(),
    db
      .from('kalshirust_window_scores')
      .select('*')
      .gte('close_time', since)
      .order('close_time', { ascending: true })
      .limit(200),
    db
      .from('kalshirust_events')
      .select('ticker, live, source, client_order_id, pnl_cents')
      .eq('kind', 'settle')
      .gte('created_at', since)
      .or('and(source.eq.bot,live.eq.true),client_order_id.like.sim-%')
      .not('pnl_cents', 'is', null)
      .limit(1000),
  ]);
  const failed = [config, scores, settles].find((r) => r.error)?.error;
  if (failed) return NextResponse.json({ error: failed.message }, { status: 500 });

  const status = config.data?.live_status as
    | { gauge?: GaugeNow; created_at?: string }
    | null
    | undefined;
  const fresh = status?.created_at && Date.now() - Date.parse(status.created_at) < 120_000;
  const now = fresh ? (status?.gauge ?? null) : null;
  const rows = (scores.data ?? []) as WindowScoreRow[];
  const bets: GaugeBet[] = (settles.data ?? []).map((s) => ({
    ticker: s.ticker as string,
    account: s.live ? 'live' : 'paper',
    won: (s.pnl_cents as number) > 0,
  }));
  const windows = scoreWindows(rows, bets);
  const body = {
    now,
    asOf: status?.created_at ?? null,
    hours: HOURS,
    volVsAverage: volVsAverage(now?.vol_1h_usd, rows),
    windows: windows.slice(-RECENT).reverse(),
    record: gaugeRecord(windows),
  };
  cache = { at: Date.now(), body };
  return NextResponse.json(body, { headers });
}
