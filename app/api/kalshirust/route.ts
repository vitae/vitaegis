import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import {
  onRecord,
  PAPER_ORDER_PREFIX,
  paperAccount,
  summarize,
  summarizeBacktest,
  WINDOWS_PER_DAY,
  type KalshirustConfig,
  type KalshirustEvent,
} from '@/lib/kalshirust';
import { learningLog } from '@/lib/kalshirust-learning';

export const dynamic = 'force-dynamic';

/** Closed windows the ledger on /kalshirust can scroll back through: three days. */
const LEDGER_WINDOWS = 3 * WINDOWS_PER_DAY;
/** Learning-log rows read: the tuner writes a scorecard an hour and a note per change. */
const LEARN_ROWS = 300;
/** Simulated-account rows read: a signal and a settle a trade. */
const PAPER_ROWS = 2000;
const MISSING = 'kalshirust tables missing: run supabase/migrations/20261101130000_kalshirust.sql';

/** How long one read of the tables serves every open HUD: the live quote between reads comes from the bot's push. */
const TTL_MS = 5_000;
const FRESH_FLOOR_MS = 300;
/** A read that takes longer than this is answered with an error instead of hanging the page. */
const READ_TIMEOUT_MS = 10_000;
const NO_STORE = { 'Cache-Control': 'no-store' };
const HEADERS = { 'Cache-Control': 'public, s-maxage=1, stale-while-revalidate=10' };
let cached: { at: number; body: unknown } | null = null;
let pending: Promise<Answer> | null = null;

type Answer = { status: number; body: unknown };

/** Everything /kalshirust shows, read at most once every few seconds however many pages poll it. Public. */
export async function GET(req: NextRequest) {
  const fresh = req.nextUrl.searchParams.has('fresh');
  const headers = fresh ? NO_STORE : HEADERS;
  if (!cached || Date.now() - cached.at >= (fresh ? FRESH_FLOOR_MS : TTL_MS)) {
    pending ??= Promise.race([
      read(),
      new Promise<Answer>((resolve) =>
        setTimeout(
          () =>
            resolve(
              cached
                ? { status: 200, body: cached.body }
                : { status: 503, body: { error: 'The database is slow to answer; retrying.' } },
            ),
          READ_TIMEOUT_MS,
        ),
      ),
    ]).finally(() => {
      pending = null;
    });
    const answer = await pending;
    if (answer.status !== 200) {
      return NextResponse.json(answer.body, { status: answer.status, headers: NO_STORE });
    }
    return NextResponse.json(answer.body, { headers });
  }
  return NextResponse.json(cached.body, { headers });
}

/** The bot's mode, newest heartbeat, closed windows, trades, errors, the backtest and the learning log. */
async function read(): Promise<Answer> {
  const db = supabaseAdmin();
  if (!db) return { status: 503, body: { error: 'Supabase is not configured' } };

  const config = await db.from('kalshirust_config').select('*').eq('id', 1).maybeSingle();
  const cfg = (config.data ?? null) as KalshirustConfig | null;
  const since = cfg?.shown_since ?? null;
  const newest = (limit = 400) => {
    const q = db
      .from('kalshirust_events')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    return since ? q.gte('created_at', since) : q;
  };
  const [events, closes, tradeRows, btSettles, btSignals, reconcile, learn, paper] =
    await Promise.all([
      newest().neq('source', 'backtest').neq('kind', 'learn'),
      newest(LEDGER_WINDOWS)
        .eq('kind', 'status')
        .eq('source', 'bot')
        .eq('seconds_to_close', 0)
        .like('message', 'settled %'),
      newest().in('kind', ['signal', 'settle']).eq('live', true).neq('source', 'backtest'),
      newest().eq('source', 'backtest').eq('kind', 'settle'),
      newest().eq('source', 'backtest').eq('kind', 'signal'),
      newest(1).eq('kind', 'reconcile'),
      newest(LEARN_ROWS).eq('kind', 'learn'),
      newest(PAPER_ROWS)
        .in('kind', ['signal', 'settle'])
        .eq('source', 'shadow')
        .like('client_order_id', `${PAPER_ORDER_PREFIX}%`),
    ]);
  const failed = [
    config,
    events,
    closes,
    tradeRows,
    btSettles,
    btSignals,
    reconcile,
    learn,
    paper,
  ].find((r) => r.error)?.error;
  if (failed) {
    const missing = failed.code === '42P01' || /kalshirust/.test(failed.message);
    return { status: 500, body: { error: missing ? MISSING : failed.message } };
  }

  const live = new Map<string, KalshirustEvent>();
  const rows = [
    ...(events.data ?? []),
    ...(closes.data ?? []),
    ...(tradeRows.data ?? []),
    ...(reconcile.data ?? []),
  ];
  for (const e of rows as KalshirustEvent[]) {
    if ((e.kind === 'signal' || e.kind === 'settle') && !e.live) continue;
    live.set(e.id, e);
  }
  const quote = cfg?.live_status;
  if (quote?.created_at && (!since || quote.created_at >= since)) {
    live.set('live', { ...quote, id: 'live', kind: 'status', source: 'bot' } as KalshirustEvent);
  }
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
      shownSince: since,
      realFlatDollars: Number(cfg?.real_flat_dollars) || null,
    },
    ...summarize(onRecord([...live.values()])),
    backtest: summarizeBacktest(
      (btSignals.data ?? []) as KalshirustEvent[],
      (btSettles.data ?? []) as KalshirustEvent[],
    ),
    learning: learningLog((learn.data ?? []) as KalshirustEvent[]),
    paper: paperAccount((paper.data ?? []) as KalshirustEvent[]),
    generatedAt: new Date().toISOString(),
  };
  cached = { at: Date.now(), body };
  return { status: 200, body };
}
