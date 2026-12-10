import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { predictionWindowFromRow, type PredictionWindow } from '@/lib/kalshirust-predictions';

export const dynamic = 'force-dynamic';

const TTL_MS = 30_000;
const HOURS = 7 * 24;
let cached: { at: number; body: { windows: PredictionWindow[]; asOf: string } } | null = null;

/** The bot's up/down call each minute from 14 to 5 minutes left in every window, with the result. Public, cached 30 seconds. */
export async function GET() {
  const headers = { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=60' };
  if (cached && Date.now() - cached.at < TTL_MS) return NextResponse.json(cached.body, { headers });

  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const [{ data, error }, config] = await Promise.all([
    db.rpc('kalshirust_predictions', { p_hours: HOURS }),
    db.from('kalshirust_config').select('shown_since').eq('id', 1).maybeSingle(),
  ]);
  const since = Date.parse(
    (config.data as { shown_since?: string | null } | null)?.shown_since ?? '',
  );
  if (error) {
    const missing = error.code === 'PGRST202' || error.code === '42883';
    return NextResponse.json(
      {
        error: missing
          ? 'predictions function missing: run supabase/migrations/20261209070000_kalshirust_predictions.sql'
          : error.message,
      },
      { status: 500 },
    );
  }
  const body = {
    windows: ((data ?? []) as Parameters<typeof predictionWindowFromRow>[0][])
      .map(predictionWindowFromRow)
      .filter((w) => !since || Date.parse(w.closeTime ?? '') > since),
    asOf: new Date().toISOString(),
  };
  cached = { at: Date.now(), body };
  return NextResponse.json(body, { headers });
}
