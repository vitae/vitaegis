import { describe, expect, it } from 'vitest';
import { riskRecord, riskRuleBets, type RiskSettle } from './kalshirust-risk';

const settle = (id: string, pnl: number | null): RiskSettle => ({
  client_order_id: id,
  ticker: 'KXBTC15M-26DEC270300-00',
  close_time: '2026-12-27T08:00:00Z',
  side: 'yes',
  seconds_to_close: 120,
  price_cents: 80,
  count: 125,
  cost_cents: 10_000,
  fee_cents: 140,
  pnl_cents: pnl,
});

describe('risk account', () => {
  it('reads the rule from the order id and leaves unsettled bets out', () => {
    const bets = riskRuleBets([
      settle('risk-analog-KXBTC15M-26DEC270300-00-1', 2_360),
      settle('risk-diprule-KXBTC15M-26DEC270300-00-2', -10_140),
      settle('risk-analog-KXBTC15M-26DEC270300-00-3', null),
    ]);
    expect(bets.map((b) => [b.rule, b.won, b.costCents])).toEqual([
      ['analog', true, 10_140],
      ['diprule', false, 10_140],
    ]);
    expect(riskRecord([]).map((r) => r.name)).toEqual(['Forecast', 'Analog']);
    expect(riskRecord(bets)).toEqual([
      { name: 'Forecast', wins: 0, losses: 0, pnlCents: 0 },
      { name: 'Analog', wins: 1, losses: 0, pnlCents: 2_360 },
      { name: 'Dip Rule', wins: 0, losses: 1, pnlCents: -10_140 },
    ]);
  });
});
