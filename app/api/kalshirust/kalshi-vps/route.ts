import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { summarize, type KalshirustConfig, type KalshirustEvent } from '@/lib/kalshirust';

export const dynamic = 'force-dynamic';

const TTL_MS = 5_000;
const FRESH_FLOOR_MS = 300;
const TRADE_ROWS = 1000;
let cache: { at: number; body: unknown } | null = null;

/** The Kalshi VPS bot's own config and real-money trades (kalshirust2_*), apart from the Hermes bot's. Public, read only. */
export async function GET(req: NextRequest) {
  const fresh = req.nextUrl.searchParams.has('fresh');
  const headers = fresh
    ? { 'Cache-Control': 'no-store' }
    : { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=30' };
  if (cache && Date.now() - cache.at < (fresh ? FRESH_FLOOR_MS : TTL_MS))
    return NextResponse.json(cache.body, { headers });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

  const config = await db.from('kalshirust2_config').select('*').eq('id', 1).maybeSingle();
  const since = (config.data as { shown_since?: string | null } | null)?.shown_since ?? null;
  const [trades, paper, status] = await Promise.all([
    db
      .from('kalshirust2_events')
      .select('*')
      .in('kind', ['signal', 'settle'])
      .eq('live', true)
      .gte('created_at', since ?? '1970-01-01T00:00:00Z')
      .order('created_at', { ascending: false })
      .limit(TRADE_ROWS),
    db
      .from('kalshirust2_events')
      .select('*')
      .in('kind', ['signal', 'settle'])
      .eq('live', false)
      .gte('created_at', since ?? '1970-01-01T00:00:00Z')
      .order('created_at', { ascending: false })
      .limit(TRADE_ROWS),
    db
      .from('kalshirust2_events')
      .select('*')
      .eq('kind', 'status')
      .order('created_at', { ascending: false })
      .limit(100),
  ]);
  const failed = [config, trades, paper, status].find((r) => r.error)?.error;
  if (failed)
    return NextResponse.json(
      { error: failed.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );

  const cfg = (config.data ?? null) as KalshirustConfig | null;
  const summary = summarize([
    ...((trades.data ?? []) as KalshirustEvent[]),
    ...((status.data ?? []) as KalshirustEvent[]),
  ]);
  const body = {
    config: {
      mode: cfg?.mode ?? 'NORMAL',
      updatedAt: cfg?.updated_at ?? null,
      desiredState: cfg?.desired_state ?? 'stopped',
      commandAt: cfg?.command_at ?? null,
      hostName: cfg?.host_name ?? null,
      hostStatus: cfg?.host_status ?? null,
      hostSeenAt: cfg?.host_seen_at ?? null,
      botStartedAt: cfg?.bot_started_at ?? null,
      shownSince: cfg?.shown_since ?? null,
    },
    realFlatDollars:
      Number((cfg as { real_flat_dollars?: unknown } | null)?.real_flat_dollars) || null,
    trades: summary.trades.filter((t) => t.source !== 'manual'),
    paperTrades: summarize((paper.data ?? []) as KalshirustEvent[]).trades.filter(
      (t) => !t.live && t.source !== 'manual',
    ),
    liveStop: summary.liveStop ?? null,
    live: summary.online && summary.status?.live === true,
  };
  cache = { at: Date.now(), body };
  return NextResponse.json(body, { headers });
}
