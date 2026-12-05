import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { adminAuthed } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

const STAKES = [5, 10, 20];
const COLUMNS = 'id, created_at, ticker, side, dollars, status, message, price_cents, count';

/** Queues a manual buy on the current BTC window; the Rust bot places it and writes the result back. */
export async function POST(req: NextRequest) {
  if (!adminAuthed(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

  const body = (await req.json().catch(() => null)) as {
    ticker?: unknown;
    side?: unknown;
    dollars?: unknown;
  } | null;
  const { ticker, side, dollars } = body ?? {};
  if (typeof ticker !== 'string' || !/^KXBTC15M-[A-Z0-9-]{6,40}$/.test(ticker)) {
    return NextResponse.json({ error: 'ticker must be a 15 minute BTC window' }, { status: 400 });
  }
  if (side !== 'yes' && side !== 'no') {
    return NextResponse.json({ error: 'side must be yes or no' }, { status: 400 });
  }
  if (typeof dollars !== 'number' || !STAKES.includes(dollars)) {
    return NextResponse.json({ error: 'dollars must be 5, 10 or 20' }, { status: 400 });
  }

  const { data, error } = await db
    .from('kalshirust_orders')
    .insert({ ticker, side, dollars })
    .select(COLUMNS)
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ order: data });
}

export async function GET(req: NextRequest) {
  if (!adminAuthed(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });

  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!/^[0-9a-f-]{36}$/.test(id)) {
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
