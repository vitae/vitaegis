/** One settled bot trade as `kalshirust_trade_reviews` records it. Side-signed fields favour the bought side when positive. */
export type TradeReview = {
  id: string;
  account: 'live' | 'sim' | 'paper';
  rule: string;
  ticker: string;
  side: string;
  entry_at: string;
  secs_left: number | null;
  price_c: number | null;
  stake_cents: number | null;
  won: boolean;
  pnl_cents: number | null;
  lead_pct: number | null;
  z: number | null;
  move60: number | null;
  move180: number | null;
  move300: number | null;
  range15: number | null;
  flow60: number | null;
  book_imb: number | null;
  imb25: number | null;
  ofi60: number | null;
  k_depth: number | null;
  first_against_secs: number | null;
  crosses: number | null;
  worst_pct: number | null;
  cause: string | null;
};

export type CauseLine = { rule: string; account: string; cause: string; trades: number; pnlCents: number };

/** Trades and profit per rule, account and cause, biggest losses first. */
export function reviewSummary(rows: TradeReview[]): CauseLine[] {
  const by = new Map<string, CauseLine>();
  for (const r of rows) {
    const cause = r.cause ?? (r.won ? 'win' : 'loss');
    const key = `${r.rule}\u0000${r.account}\u0000${cause}`;
    const line = by.get(key) ?? { rule: r.rule, account: r.account, cause, trades: 0, pnlCents: 0 };
    line.trades += 1;
    line.pnlCents += r.pnl_cents ?? 0;
    by.set(key, line);
  }
  return [...by.values()].sort((a, b) => a.pnlCents - b.pnlCents);
}
