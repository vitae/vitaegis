import { NextResponse } from 'next/server';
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

/** Everything /kalshirust shows: the bot's mode, newest heartbeat, closed windows, trades, errors, the backtest and the learning log. Public. */
export async function GET() {
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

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
    return NextResponse.json({ error: missing ? MISSING : failed.message }, { status: 500 });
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
  return NextResponse.json(
    {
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
      },
      ...summarize(onRecord([...live.values()])),
      backtest: summarizeBacktest(
        (btSignals.data ?? []) as KalshirustEvent[],
        (btSettles.data ?? []) as KalshirustEvent[],
      ),
      learning: learningLog((learn.data ?? []) as KalshirustEvent[]),
      paper: paperAccount((paper.data ?? []) as KalshirustEvent[]),
      generatedAt: new Date().toISOString(),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
