import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

export const HUD_TOKEN_HEADER = 'x-hud-token';
export const HUD_TOKEN_MS = 30 * 60_000;

const hashEnv = () => process.env.KALSHIRUST_HUD_PASSWORD_HASH;

/** Checks a typed password against the stored `scrypt$salt$hash` (hex), in constant time. */
export function passwordMatches(sent: string, stored = hashEnv()): boolean {
  const [scheme, salt, hash] = (stored ?? '').trim().split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'hex');
  if (want.length === 0) return false;
  const got = scryptSync(sent, Buffer.from(salt, 'hex'), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

const sign = (exp: number, secret: string) =>
  createHmac('sha256', secret).update(`hud.${exp}`).digest('hex');

/** A token that proves the password was typed, good for HUD_TOKEN_MS. */
export function issueToken(now = Date.now(), secret = hashEnv()): string | null {
  if (!secret) return null;
  const exp = now + HUD_TOKEN_MS;
  return `${exp}.${sign(exp, secret)}`;
}

export function tokenValid(token: string | null | undefined, now = Date.now(), secret = hashEnv()) {
  if (!token || !secret) return false;
  const [expText, mac] = token.split('.');
  const exp = Number(expText);
  if (!Number.isFinite(exp) || !mac || exp < now || exp > now + HUD_TOKEN_MS + 60_000) return false;
  const want = Buffer.from(sign(exp, secret));
  const got = Buffer.from(mac);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The gate for every HUD button that writes: a token from /api/kalshirust/unlock. */
export function hudAuthed(req: Request) {
  return tokenValid(req.headers.get(HUD_TOKEN_HEADER));
}
