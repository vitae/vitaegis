import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import type { CalibrationCell } from '@/lib/kalshirust-patterns';

export const dynamic = 'force-dynamic';

const TTL_MS = 15 * 60_000;
let cached: {
  at: number;
  body: { cells: CalibrationCell[]; windows: number; asOf: string };
} | null = null;

interface Row {
  secs_left: number;
  price_lo: number;
  n: number;
  avg_ask_cents: number | string;
  win_pct: number | string;
  ev_cents: number | string;
  windows: number;
}

/** The market's record for the pattern lab on /kalshirust: win rate against the ask by price and time left. Public, cached 15 minutes. */
export async function GET() {
  const headers = { 'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=3600' };
  if (cached && Date.now() - cached.at < TTL_MS) return NextResponse.json(cached.body, { headers });

  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const { data, error } = await db.rpc('kalshirust_calibration');
  if (error) {
    const missing = error.code === 'PGRST202' || error.code === '42883';
    return NextResponse.json(
      {
        error: missing
          ? 'calibration function missing: run supabase/migrations/20261205220000_kalshirust_calibration.sql'
          : error.message,
      },
      { status: 500 },
    );
  }
  const rows = (data ?? []) as Row[];
  const body = {
    cells: rows.map((r) => ({
      secsLeft: r.secs_left,
      priceLo: r.price_lo,
      n: r.n,
      avgAskCents: Number(r.avg_ask_cents),
      winPct: Number(r.win_pct),
      evCents: Number(r.ev_cents),
    })),
    windows: rows[0]?.windows ?? 0,
    asOf: new Date().toISOString(),
  };
  cached = { at: Date.now(), body };
  return NextResponse.json(body, { headers });
}
