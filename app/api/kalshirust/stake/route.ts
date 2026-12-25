import { NextRequest, NextResponse } from 'next/server';
import { passwordMatches } from '@/lib/hud-auth';
import { clientIp, rateLimit, tooMany } from '@/lib/rate-limit';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const WINDOW_MS = 15 * 60_000;
const SIZES = [1, 10, 20, 50, 100, 500, 1000];

/** Sets the Kalshi VPS bot's flat real bet size (kalshirust2_config.real_flat_dollars) behind its own password. `dollars: null` goes back to the default. */
export async function POST(req: NextRequest) {
  const mine = rateLimit(`stake:${clientIp(req)}`, 5, WINDOW_MS);
  const all = rateLimit('stake:all', 40, WINDOW_MS);
  if (!mine.ok || !all.ok) {
    return tooMany(
      'Too many tries. Wait a few minutes.',
      Math.max(mine.retryAfterS, all.retryAfterS),
    );
  }
  const stored = process.env.KALSHIRUST_STAKE_PASSWORD_HASH;
  if (!stored) {
    return NextResponse.json({ error: 'The bet size password is not set up' }, { status: 503 });
  }
  const body = (await req.json().catch(() => null)) as {
    password?: unknown;
    dollars?: unknown;
  } | null;
  const password = typeof body?.password === 'string' ? body.password.slice(0, 200) : '';
  if (!password || !passwordMatches(password, stored)) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return NextResponse.json({ error: 'Wrong password' }, { status: 403 });
  }
  const dollars = body?.dollars;
  if (dollars !== null && !(typeof dollars === 'number' && SIZES.includes(dollars))) {
    return NextResponse.json(
      { error: `Bet size must be one of ${SIZES.map((d) => `$${d}`).join(', ')}` },
      { status: 400 },
    );
  }
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const rounded = dollars === null ? null : Math.round((dollars as number) * 100) / 100;
  const { error } = await db
    .from('kalshirust2_config')
    .upsert(
      { id: 1, real_flat_dollars: rounded, updated_at: new Date().toISOString() },
      { onConflict: 'id' },
    );
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ dollars: rounded });
}
