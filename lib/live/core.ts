export const BADGES = ['MOD', 'SUPPORTER', 'BOT', 'VIP', 'OWNER'] as const;
export type Badge = (typeof BADGES)[number];

export const MAX_BODY = 300;
export const SUPPORTER_CENTS = 500;
export const BURST_LIMIT = 5;
export const BURST_WINDOW_S = 10;
export const NAME_RE = /^[A-Za-z0-9_]{3,20}$/;
export const TIP_MIN_CENTS = 100;
export const TIP_MAX_CENTS = 50_000;

export function cleanBody(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_BODY);
}

export function badgeFor(role: string, supporterCents: number, owner: boolean): Badge | null {
  if (owner) return 'OWNER';
  if (role === 'mod') return 'MOD';
  if (role === 'vip') return 'VIP';
  if (supporterCents >= SUPPORTER_CENTS) return 'SUPPORTER';
  return null;
}

export function creditsForTip(cents: number): number {
  const per = Number(process.env.LIVE_CREDITS_PER_DOLLAR ?? 1);
  const rate = Number.isFinite(per) && per > 0 ? per : 1;
  return Math.max(0, Math.floor((cents / 100) * rate));
}

export function validTipCents(v: unknown): number | null {
  const n = typeof v === 'number' ? v : NaN;
  return Number.isInteger(n) && n >= TIP_MIN_CENTS && n <= TIP_MAX_CENTS ? n : null;
}

export type SlowVerdict = { ok: true } | { ok: false; waitS: number };

export function slowModeVerdict(
  slowS: number,
  lastAt: number | null,
  now: number,
  exempt: boolean,
): SlowVerdict {
  if (exempt || slowS <= 0 || lastAt === null) return { ok: true };
  const wait = Math.ceil((lastAt + slowS * 1000 - now) / 1000);
  return wait > 0 ? { ok: false, waitS: wait } : { ok: true };
}

export function banActive(until: string | null, now: number): boolean {
  return until === null || Date.parse(until) > now;
}

export function ownerEmails(): Set<string> {
  return new Set(
    (process.env.LIVE_OWNER_EMAILS ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function pct(votes: number, total: number): number {
  return total > 0 ? Math.round((votes / total) * 100) : 0;
}
