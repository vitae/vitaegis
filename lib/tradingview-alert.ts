export type TvAlert = {
  signal: string;
  side: 'up' | 'down' | null;
  symbol: string | null;
  price: number | null;
  note: string | null;
  raw: Record<string, unknown>;
};

const str = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

export function parseTvBody(text: string): { secret: string | null; alert: TvAlert | null } {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { secret: null, alert: null };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { secret: null, alert: null };
  const { secret, ...raw } = body as Record<string, unknown>;
  const side = String(raw.side ?? '').toLowerCase();
  const price = Number(raw.price);
  return {
    secret: typeof secret === 'string' ? secret : null,
    alert: {
      signal: str(raw.signal, 80) ?? 'alert',
      side: side === 'up' || side === 'down' ? side : null,
      symbol: str(raw.symbol, 40),
      price: Number.isFinite(price) && raw.price !== '' && raw.price != null ? price : null,
      note: str(raw.note, 300),
      raw,
    },
  };
}
