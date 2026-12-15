import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { summarize, type IbkrEvent, type IbkrResearch } from '@/lib/ibkr-hud';

export const dynamic = 'force-dynamic';

const EVENT_ROWS = 1000;
const RESEARCH_ROWS = 60;
const MISSING = 'ibkr tables missing: run supabase/migrations/20261215230000_ibkr_engine.sql';
const HEADERS = { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=20' };

/** Everything /ibkr shows. Public, read-only: the HUD has no controls and places no orders. */
export async function GET() {
  const sb = supabaseAdmin();
  if (!sb) return NextResponse.json({ error: 'supabase not configured' }, { status: 503 });
  const [events, research] = await Promise.all([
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
      at: new Date().toISOString(),
    },
    { headers: HEADERS },
  );
}
