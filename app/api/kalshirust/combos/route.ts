import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { comboBoard, type ComboRow } from '@/lib/kalshirust-combos';

export const dynamic = 'force-dynamic';

const TTL_MS = 15_000;
const MAX_DAYS = 14;
const cache = new Map<number, { at: number; body: unknown }>();

/** The bot's paper combos on Kalshi's 15-minute crypto and metals markets, for the Combos section of /kalshirust.
 * Public, read only, cached 15 s. No combo order is ever placed. */
export async function GET(req: Request) {
  const headers = { 'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=30' };
  const asked = Number(new URL(req.url).searchParams.get('days') ?? 3);
  const days = Math.min(MAX_DAYS, Math.max(1, Number.isFinite(asked) ? Math.round(asked) : 3));
  const hit = cache.get(days);
  if (hit && Date.now() - hit.at < TTL_MS) return NextResponse.json(hit.body, { headers });

  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const rows: ComboRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('kalshirust_combos')
      .select('*')
      .gte('ts', since)
      .order('ts', { ascending: false })
      .range(from, from + 999);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    rows.push(...((data ?? []) as ComboRow[]));
    if (!data || data.length < 1000) break;
  }
  const body = { days, asOf: new Date().toISOString(), ...comboBoard(rows) };
  cache.set(days, { at: Date.now(), body });
  return NextResponse.json(body, { headers });
}
