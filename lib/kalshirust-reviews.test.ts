import { describe, expect, it } from 'vitest';
import { reviewSummary, type TradeReview } from './kalshirust-reviews';

const row = (rule: string, won: boolean, pnl: number, cause: string | null): TradeReview =>
  ({ id: rule + pnl, account: 'sim', rule, won, pnl_cents: pnl, cause }) as TradeReview;

describe('reviewSummary', () => {
  it('groups by rule, account and cause with the biggest loss first', () => {
    const out = reviewSummary([
      row('gap rule', false, -500, 'bought too close to the strike (under 0.6 sigma)'),
      row('gap rule', false, -300, 'bought too close to the strike (under 0.6 sigma)'),
      row('sure', true, 40, 'clean win'),
      row('sure', false, -100, null),
    ]);
    expect(out.map((l) => [l.rule, l.cause, l.trades, l.pnlCents])).toEqual([
      ['gap rule', 'bought too close to the strike (under 0.6 sigma)', 2, -800],
      ['sure', 'loss', 1, -100],
      ['sure', 'clean win', 1, 40],
    ]);
  });
});
