import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import {
  summarize,
  summarizeDesk,
  type DeskBeat,
  type DeskOrder,
  type DeskPosition,
  type DeskSignal,
  type IbkrEvent,
  type IbkrResearch,
} from '@/lib/ibkr-hud';

export const dynamic = 'force-dynamic';

const EVENT_ROWS = 1000;
const RESEARCH_ROWS = 60;
const SIGNAL_ROWS = 400;
const MISSING = 'ibkr tables missing: run supabase/migrations/20261215230000_ibkr_engine.sql';
const HEADERS = { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=20' };

/** Everything /ibkr shows. Public, read-only: the HUD has no controls and places no orders. */
export async function GET() {
  const sb = supabaseAdmin();
  if (!sb) return NextResponse.json({ error: 'supabase not configured' }, { status: 503 });
  const [events, research, beats, signals, orders, positions, config] = await Promise.all([
    sb
      .from('ibkr_events')
      .select('id, at, kind, mode, idempotency_key, underlying, detail')
      .order('at', { ascending: false })
      .limit(EVENT_ROWS),
    sb
      .from('ibkr_research')
      .select('id, at, kind, title, body, status')
      .order('at', { ascending: false })
      .limit(RESEARCH_ROWS),
    sb
      .from('ibkr_account')
      .select(
        'at, mode, gateway, market_open, net_liq, buying_power, day_pnl, open_risk, open_positions, working_orders, kill, note',
      )
      .order('at', { ascending: false })
      .limit(1),
    sb
      .from('ibkr_signals')
      .select(
        'id, at, run_id, mode, symbol, trend, structure, expiry, price, is_credit, max_loss, breakeven, spot, market_odds, model_odds, edge, verdict, reasons',
      )
      .order('at', { ascending: false })
      .limit(SIGNAL_ROWS),
    sb
      .from('ibkr_orders')
      .select(
        'order_key, at, symbol, structure, action, contracts, limit_price, status, fill_price, reason',
      )
      .eq('status', 'working')
      .order('at', { ascending: false })
      .limit(50),
    sb
      .from('ibkr_positions')
      .select(
        'position_key, symbol, structure, expiry, contracts, is_credit, entry_price, mark, pnl, max_loss, opened_at',
      )
      .eq('status', 'open')
      .order('opened_at', { ascending: false })
      .limit(50),
    sb.from('ibkr_config').select('watchlist').eq('id', 1).limit(1),
  ]);
  if (events.error) {
    const missing =
      events.error.code === '42P01' || /does not exist|schema cache/i.test(events.error.message);
    return NextResponse.json(
      { error: missing ? MISSING : events.error.message, missing },
      { status: missing ? 200 : 502 },
    );
  }
  return NextResponse.json(
    {
      hud: summarize((events.data ?? []) as IbkrEvent[], new Date()),
      research: research.error ? [] : ((research.data ?? []) as IbkrResearch[]),
      desk: summarizeDesk(
        (beats.data ?? []) as DeskBeat[],
        (signals.data ?? []) as DeskSignal[],
        (orders.data ?? []) as DeskOrder[],
        (positions.data ?? []) as DeskPosition[],
        new Date(),
        config.data?.[0]?.watchlist,
      ),
      at: new Date().toISOString(),
    },
    { headers: HEADERS },
  );
}
