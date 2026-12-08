/** Kalshi's 15-minute gold market, shaped for the paper panel at the foot of /kalshirust. No orders are placed on it. */
export interface GoldWindow {
  ticker: string;
  closeTime: string;
  strike: number;
  settle: number | null;
  result: 'yes' | 'no';
}

export interface GoldBoard {
  open: {
    ticker: string;
    closeTime: string;
    strike: number;
    upAskCents: number | null;
    downAskCents: number | null;
    volume: number | null;
  } | null;
  closed: GoldWindow[];
  ups: number;
}

type Market = Record<string, unknown>;

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number.parseFloat(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
const centsOf = (v: unknown) => {
  const n = num(v);
  return n == null ? null : Math.round(n * 100);
};

/** The open gold window and the settled ones behind it, newest first, from Kalshi's public market objects. */
export function goldBoard(open: Market | null, settled: Market[]): GoldBoard {
  const strike = num(open?.floor_strike);
  const closed = settled
    .flatMap((m): GoldWindow[] => {
      const s = num(m.floor_strike);
      const ok = typeof m.ticker === 'string' && typeof m.close_time === 'string' && s != null;
      return ok && (m.result === 'yes' || m.result === 'no')
        ? [
            {
              ticker: m.ticker as string,
              closeTime: m.close_time as string,
              strike: s,
              settle: num(m.expiration_value),
              result: m.result,
            },
          ]
        : [];
    })
    .sort((a, b) => Date.parse(b.closeTime) - Date.parse(a.closeTime));
  return {
    open:
      open &&
      typeof open.ticker === 'string' &&
      typeof open.close_time === 'string' &&
      strike != null
        ? {
            ticker: open.ticker,
            closeTime: open.close_time,
            strike,
            upAskCents: centsOf(open.yes_ask_dollars),
            downAskCents: centsOf(open.no_ask_dollars),
            volume: num(open.volume_fp),
          }
        : null,
    closed,
    ups: closed.filter((w) => w.result === 'yes').length,
  };
}
