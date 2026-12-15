import { NextResponse } from 'next/server';
import { nflRecord } from '@/lib/kalshirust-nfl-server';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

/** The NFL tracker for /kalshirust: large NFL trades as they happen and how following them did, and how our
 * leg and combo ratings did once Kalshi settled them. Public, read only, cached 30 s. */
export async function GET() {
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  try {
    return NextResponse.json(await nflRecord(db), { headers: { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=60' } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not read the NFL record' }, { status: 500 });
  }
}
