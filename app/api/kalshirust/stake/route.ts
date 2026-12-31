import { NextRequest, NextResponse } from 'next/server';
import { passwordMatches } from '@/lib/hud-auth';
import { clientIp, rateLimit, tooMany } from '@/lib/rate-limit';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const WINDOW_MS = 15 * 60_000;
const SIZES = {
  vps: [1, 5, 10, 20, 50, 100, 500, 1000],
  main: [1, 10, 20, 50, 100, 500, 1000],
};

const ACCOUNTS = {
  vps: { table: 'kalshirust2_config', hashEnv: 'KALSHIRUST_STAKE_PASSWORD_HASH' },
  main: { table: 'kalshirust_config', hashEnv: 'KALSHIRUST_STAKE_MAIN_PASSWORD_HASH' },
} as const;

/** Sets a bot's flat real bet size (real_flat_dollars on its config table) behind that account's own password. `account` is "vps" (the default) or "main". `dollars: null` goes back to the default. */
export async function POST(req: NextRequest) {
  const mine = rateLimit(`stake:${clientIp(req)}`, 5, WINDOW_MS);
  const all = rateLimit('stake:all', 40, WINDOW_MS);
  if (!mine.ok || !all.ok) {
    return tooMany(
      'Too many tries. Wait a few minutes.',
      Math.max(mine.retryAfterS, all.retryAfterS),
    );
  }
  const body = (await req.json().catch(() => null)) as {
    account?: unknown;
    password?: unknown;
    dollars?: unknown;
  } | null;
  const which = body?.account === 'main' ? 'main' : 'vps';
  const account = ACCOUNTS[which];
  const sizes = SIZES[which];
  const stored = process.env[account.hashEnv];
  if (!stored) {
    return NextResponse.json({ error: 'The bet size password is not set up' }, { status: 503 });
  }
  const password = typeof body?.password === 'string' ? body.password.slice(0, 200) : '';
  if (!password || !passwordMatches(password, stored)) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return NextResponse.json({ error: 'Wrong password' }, { status: 403 });
  }
  const dollars = body?.dollars;
  if (dollars !== null && !(typeof dollars === 'number' && sizes.includes(dollars))) {
    return NextResponse.json(
      { error: `Bet size must be one of ${sizes.map((d) => `$${d}`).join(', ')}` },
      { status: 400 },
    );
  }
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const rounded = dollars === null ? null : Math.round((dollars as number) * 100) / 100;
  const { error } = await db
    .from(account.table)
    .upsert(
      { id: 1, real_flat_dollars: rounded, updated_at: new Date().toISOString() },
      { onConflict: 'id' },
    );
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ dollars: rounded });
}
