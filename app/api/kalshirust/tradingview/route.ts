import { NextRequest, NextResponse } from 'next/server';
import { secretsMatch } from '@/lib/admin-auth';
import { supabaseAdmin } from '@/lib/supabase';
import { parseTvBody } from '@/lib/tradingview-alert';

export const dynamic = 'force-dynamic';

/** TradingView webhook. Records the alert as a paper signal; it never places an order. */
export async function POST(req: NextRequest) {
  const expected = process.env.TRADINGVIEW_WEBHOOK_SECRET;
  if (!expected) return NextResponse.json({ error: 'Not configured' }, { status: 503 });
  const text = await req.text();
  if (text.length > 4_000) return NextResponse.json({ error: 'Too large' }, { status: 413 });
  const { secret, alert } = parseTvBody(text);
  if (!secretsMatch(secret, expected)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!alert) return NextResponse.json({ error: 'Bad body' }, { status: 400 });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const { error } = await db.from('kalshirust_tv_alerts').insert(alert);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
