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

const FOUL = ['fuck', 'shit', 'bitch', 'cunt', 'nigg', 'fag', 'retard', 'rape', 'kys'];

/** Letters-only match so "f.u.c.k" and "sh1t" style dodges are caught. Server-side; the browser is never trusted. */
export function hasFoulLanguage(text: string): boolean {
  const flat = text
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/[4@]/g, 'a')
    .replace(/[5$]/g, 's')
    .replace(/[^a-z]/g, '');
  return FOUL.some((w) => flat.includes(w));
}

export function clientIp(headers: { get(name: string): string | null }): string | null {
  const fwd = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return fwd || headers.get('x-real-ip')?.trim() || null;
}

export function autoBanStrikes(): number {
  const n = Number(process.env.LIVE_AUTO_IPBAN_STRIKES ?? 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

export interface TipTier {
  name: string;
  icon: string;
  min: number;
}

const TIERS: TipTier[] = [
  { name: 'SATS', icon: 'bolt', min: 100 },
  { name: 'CASH', icon: 'cash', min: 500 },
  { name: 'GOLD', icon: 'gold', min: 1000 },
  { name: 'ROCKET', icon: 'rocket', min: 2500 },
  { name: 'DIAMOND', icon: 'diamond', min: 10000 },
];

export function tipTier(cents: number): TipTier {
  let tier = TIERS[0];
  for (const t of TIERS) if (cents >= t.min) tier = t;
  return tier;
}

const HYPE_STEPS = [1000, 2500, 5000, 10000];

/** Tips inside the window fill a meter; each step crossed is a hype level (0 to 4). */
export function hypeState(
  tips: { amount_cents: number; created_at?: string }[],
  now: number,
  windowMs = 10 * 60_000,
): { cents: number; level: number; next: number | null } {
  const cents = tips
    .filter((t) => t.created_at && now - Date.parse(t.created_at) <= windowMs)
    .reduce((n, t) => n + t.amount_cents, 0);
  const level = HYPE_STEPS.filter((s) => cents >= s).length;
  return { cents, level, next: HYPE_STEPS[level] ?? null };
}

/** Chat shortcuts that turn into plain messages: /roll [sides], /flip. Anything else is unchanged. */
export function expandCommand(body: string, rand: () => number = Math.random): string {
  const m = /^\/(roll|flip)(?:\s+(\d{1,4}))?\s*$/i.exec(body.trim());
  if (!m) return body;
  if (m[1].toLowerCase() === 'flip')
    return `/me flips a coin: ${rand() < 0.5 ? 'HEADS' : 'TAILS'} :bolt:`;
  const sides = Math.min(1000, Math.max(2, Number(m[2] ?? 100)));
  return `/me rolls d${sides}: ${Math.floor(rand() * sides) + 1} :diamond:`;
}
