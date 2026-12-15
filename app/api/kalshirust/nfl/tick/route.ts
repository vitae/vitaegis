import { NextRequest, NextResponse } from 'next/server';
import { cronAuthed } from '@/lib/admin-auth';
import { runTick } from '@/lib/kalshirust-nfl-server';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Driven every minute by the Vercel cron in vercel.json (CRON_SECRET bearer): records large NFL trades from
 * Kalshi's public feed, saves our ratings before kickoff and scores settled markets. Places no orders. */
export async function GET(req: NextRequest) {
  if (!cronAuthed(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  try {
    return NextResponse.json({ ok: true, ...(await runTick(db)) });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('nfl tick failed:', message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
