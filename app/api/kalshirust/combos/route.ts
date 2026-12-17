import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import {
  comboBoard,
  marketsFromPicks,
  movesWith,
  replayCombos,
  type ComboRow,
  type PickRow,
} from '@/lib/kalshirust-combos';

export const dynamic = 'force-dynamic';

const TTL_MS = 15_000;
const MAX_DAYS = 14;
const PICKS_TTL_MS = 120_000;
const PICK_DAYS = 7;
const cache = new Map<number, { at: number; body: unknown }>();
let pickCache: { at: number; picks: PickRow[] } | null = null;

async function recentPicks(db: NonNullable<ReturnType<typeof supabaseAdmin>>): Promise<PickRow[]> {
  if (pickCache && Date.now() - pickCache.at < PICKS_TTL_MS) return pickCache.picks;
  const since = new Date(Date.now() - PICK_DAYS * 86_400_000).toISOString();
  const picks: PickRow[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await db
      .from('kalshirust_combo_picks')
      .select('close_ts,name,side,p,commodity,hit')
      .gte('close_ts', since)
      .order('close_ts', { ascending: false })
      .range(from, from + 999);
    if (error) return pickCache?.picks ?? [];
    picks.push(...((data ?? []) as PickRow[]));
    if (!data || data.length < 1000) break;
  }
  pickCache = { at: Date.now(), picks };
  return picks;
}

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
  const cfg = await db.from('kalshirust_config').select('shown_since').eq('id', 1).maybeSingle();
  const shown = (cfg.data as { shown_since?: string | null } | null)?.shown_since ?? '';
  const back = new Date(Date.now() - days * 86_400_000).toISOString();
  const since = shown && shown > back ? shown : back;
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
  const board = comboBoard(rows);
  const picks = await recentPicks(db);
  const markets = picks.length ? marketsFromPicks(picks) : board.markets;
  const { replay, windows: replayWindows } = replayCombos(picks, markets);
  const oil = movesWith(picks, ['BRENT', 'WTI']);
  const body = {
    days,
    asOf: new Date().toISOString(),
    ...board,
    markets,
    replay,
    replayWindows,
    oil,
  };
  cache.set(days, { at: Date.now(), body });
  return NextResponse.json(body, { headers });
}
