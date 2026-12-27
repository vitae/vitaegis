/** Client order ids of the rules the bot trades only on the Risk account (RISK_ONLY_RULES in kalshiRUST/src/main.rs). */
export const RISK_ORDER_PREFIX = 'risk-';

export interface RiskBet {
  rule: string;
  ticker: string;
  closeTime: string;
  side: 'yes' | 'no';
  /** Sigmas ahead of the strike; only the projected Forecast bets carry it. */
  sigma: number | null;
  secsLeft: number | null;
  priceCents: number;
  count: number;
  costCents: number;
  won: boolean;
  pnlCents: number;
}

export interface RiskSettle {
  client_order_id: string;
  ticker: string;
  close_time: string;
  side: 'yes' | 'no';
  seconds_to_close: number | null;
  price_cents: number;
  count: number;
  cost_cents: number;
  fee_cents: number | null;
  pnl_cents: number | null;
}

const RULE_NAMES: Record<string, string> = {
  forecast: 'Forecast',
  analog: 'Analog',
  doubledown: 'Double Down',
  comeback: 'Comeback',
  diprule: 'Dip Rule',
};

export function riskRuleBets(rows: RiskSettle[]): RiskBet[] {
  return rows.flatMap((r) =>
    r.pnl_cents == null
      ? []
      : [
          {
            rule: r.client_order_id.slice(RISK_ORDER_PREFIX.length).split('-')[0],
            ticker: r.ticker,
            closeTime: r.close_time,
            side: r.side,
            sigma: null,
            secsLeft: r.seconds_to_close,
            priceCents: r.price_cents,
            count: r.count,
            costCents: r.cost_cents + (r.fee_cents ?? 0),
            won: r.pnl_cents > 0,
            pnlCents: r.pnl_cents,
          },
        ],
  );
}

/** Each Risk rule's record, in the order the card lists them. Dip Rule was removed Dec 26, so it shows only if it has bets. */
export function riskRecord(bets: Pick<RiskBet, 'rule' | 'won' | 'pnlCents'>[]) {
  return Object.entries(RULE_NAMES).flatMap(([rule, name]) => {
    const own = bets.filter((b) => b.rule === rule);
    if (rule === 'diprule' && own.length === 0) return [];
    const wins = own.filter((b) => b.won).length;
    return {
      name,
      wins,
      losses: own.length - wins,
      pnlCents: own.reduce((a, b) => a + b.pnlCents, 0),
    };
  });
}
