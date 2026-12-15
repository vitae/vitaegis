import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { adminAuthed } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

const STAKES = [5, 10, 20];
const COLUMNS =
  'id, created_at, ticker, side, dollars, status, message, price_cents, count, limit_cents';
const ID = /^[0-9a-f-]{36}$/;

/**
 * Queues a manual buy on the current BTC window; the Rust bot places it and writes the result back.
 * With limitCents the bot waits until the side's ask is at that price or under, then buys at it.
 * With action 'cashout' the bot sells every live contract it holds on that side of the window, now.
 */
const HUD_ORDERS = false;

export async function POST(req: NextRequest) {
  if (!HUD_ORDERS) {
    return NextResponse.json({ error: 'Orders from the HUD are turned off' }, { status: 403 });
  }
  if (!adminAuthed(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

  const body = (await req.json().catch(() => null)) as {
    ticker?: unknown;
    side?: unknown;
    dollars?: unknown;
    limitCents?: unknown;
    action?: unknown;
  } | null;
  const { ticker, side, dollars, limitCents, action } = body ?? {};
  if (typeof ticker !== 'string' || !/^KXBTC15M-[A-Z0-9-]{6,40}$/.test(ticker)) {
    return NextResponse.json({ error: 'ticker must be a 15 minute BTC window' }, { status: 400 });
  }
  if (side !== 'yes' && side !== 'no') {
    return NextResponse.json({ error: 'side must be yes or no' }, { status: 400 });
  }
  if (action === 'cashout') {
    const { data, error } = await db
      .from('kalshirust_orders')
      .insert({ ticker, side, action: 'cashout', dollars: null })
      .select(COLUMNS)
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ order: data });
  }
  if (typeof dollars !== 'number' || !STAKES.includes(dollars)) {
    return NextResponse.json({ error: 'dollars must be 5, 10 or 20' }, { status: 400 });
  }
  const hasLimit = limitCents != null;
  if (
    hasLimit &&
    (typeof limitCents !== 'number' ||
      !Number.isInteger(limitCents) ||
      limitCents < 1 ||
      limitCents > 99)
  ) {
    return NextResponse.json({ error: 'limitCents must be 1 to 99' }, { status: 400 });
  }

  const { data, error } = await db
    .from('kalshirust_orders')
    .insert({ ticker, side, dollars, ...(hasLimit ? { limit_cents: limitCents } : {}) })
    .select(COLUMNS)
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ order: data });
}

/** Cancels a limit buy that is still waiting for its price. One the bot is already placing is not touched. */
export async function DELETE(req: NextRequest) {
  if (!adminAuthed(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!ID.test(id)) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  const { data, error } = await db
    .from('kalshirust_orders')
    .update({ status: 'cancelled', message: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', id)
    .in('status', ['pending', 'waiting'])
    .select(COLUMNS)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data)
    return NextResponse.json({ error: 'That order is no longer waiting' }, { status: 409 });
  return NextResponse.json({ order: data });
}

export async function GET(req: NextRequest) {
  if (!adminAuthed(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

  // With a ticker: the contracts already cashed out on that window, by side.
  const ticker = req.nextUrl.searchParams.get('ticker');
  if (ticker != null) {
    if (!/^KXBTC15M-[A-Z0-9-]{6,40}$/.test(ticker)) {
      return NextResponse.json({ error: 'ticker must be a 15 minute BTC window' }, { status: 400 });
    }
    const { data, error } = await db
      .from('kalshirust_orders')
      .select('side, count')
      .eq('ticker', ticker)
      .eq('action', 'cashout')
      .eq('status', 'filled');
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const sold = { yes: 0, no: 0 };
    for (const r of (data ?? []) as { side: string; count: number | null }[]) {
      if (r.side === 'yes' || r.side === 'no') sold[r.side] += r.count ?? 0;
    }
    return NextResponse.json({ sold });
  }
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!ID.test(id)) {
    return NextResponse.json({ error: 'id is required' }, { status: 400 });
  }
  const { data, error } = await db
    .from('kalshirust_orders')
    .select(COLUMNS)
    .eq('id', id)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ order: data });
}
