import { NextRequest, NextResponse } from 'next/server';
import { HUD_TOKEN_MS, issueToken, passwordMatches } from '@/lib/hud-auth';
import { clientIp, rateLimit, tooMany } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const WINDOW_MS = 15 * 60_000;

/** Trades a typed password for a 30 minute token that the HUD's buttons send. Tries are capped and wrong ones slowed. */
export async function POST(req: NextRequest) {
  const mine = rateLimit(`hud-unlock:${clientIp(req)}`, 5, WINDOW_MS);
  const all = rateLimit('hud-unlock:all', 40, WINDOW_MS);
  if (!mine.ok || !all.ok) {
    return tooMany(
      'Too many tries. Wait a few minutes.',
      Math.max(mine.retryAfterS, all.retryAfterS),
    );
  }
  if (!process.env.KALSHIRUST_HUD_PASSWORD_HASH) {
    return NextResponse.json({ error: 'The HUD password is not set up' }, { status: 503 });
  }
  const body = (await req.json().catch(() => null)) as { password?: unknown } | null;
  const password = typeof body?.password === 'string' ? body.password.slice(0, 200) : '';
  if (!password || !passwordMatches(password)) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return NextResponse.json({ error: 'Wrong password' }, { status: 403 });
  }
  return NextResponse.json({ token: issueToken(), expiresInMs: HUD_TOKEN_MS });
}
