import { describe, expect, it } from 'vitest';
import type { Trade } from './kalshirust';
import type { PredictionWindow } from './kalshirust-predictions';
import {
  balanceCurve,
  gapRead,
  headToHead,
  record,
  ruleBoard,
  ruleOf,
  winProfitCents,
} from './kalshirust-scoreboard';

const trade = (over: Partial<Trade>): Trade =>
  ({
    id: Math.random().toString(36),
    slot: 'other',
    at: '2026-12-09T08:00:00Z',
    live: false,
    note: 'gap rule | 600s left',
    costCents: 100,
    feeCents: 2,
    pnlCents: null,
    settledAt: null,
    ...over,
  }) as Trade;

describe('ruleOf', () => {
  it('reads the rule from the note', () => {
    expect(ruleOf(trade({ note: 'gap rule | 600s left' }))).toBe('gap');
    expect(ruleOf(trade({ note: 'paper hermes | tune x' }))).toBe('hermes');
    expect(ruleOf(trade({ note: 'late | 95s left' }))).toBe('late');
    expect(ruleOf(trade({ note: 'sim learning model buy 1 | 300s left' }))).toBe('sim 1');
    expect(ruleOf(trade({ note: 'sim learning model buy 3 | 300s left' }))).toBe('sim 3');
    expect(ruleOf(trade({ note: 'learning model buy 1 | 300s left' }))).toBe('live 1');
    expect(ruleOf(trade({ note: 'sim pullback | 300s left' }))).toBe('sim pb');
    expect(ruleOf(trade({ note: null, slot: 'fav' }))).toBe('fav');
  });
});

describe('record and ruleBoard', () => {
  const ts = [
    trade({ pnlCents: 50, settledAt: '2026-12-09T08:15:00Z' }),
    trade({ pnlCents: -100, settledAt: '2026-12-09T08:30:00Z' }),
    trade({ pnlCents: 30, settledAt: '2026-12-09T08:45:00Z' }),
    trade({}),
    trade({ live: true, note: 'late | x', pnlCents: 5, settledAt: '2026-12-09T08:45:00Z' }),
  ];
  it('counts wins, losses, open trades and profit', () => {
    const r = record(ts.slice(0, 4));
    expect(r).toMatchObject({ trades: 4, open: 1, wins: 2, losses: 1, pnlCents: -20 });
    expect(r.winRate).toBeCloseTo(2 / 3);
    expect(r.avgWinCents).toBe(40);
  });
  it('splits rules by account, best profit first', () => {
    const board = ruleBoard(ts);
    expect(board.map((b) => [b.rule, b.paper])).toEqual([
      ['late', false],
      ['gap', true],
    ]);
  });
  it('draws the balance from the start', () => {
    expect(balanceCurve(ts.slice(0, 3), 100000).map((p) => p.cents)).toEqual([
      100050, 99950, 99980,
    ]);
  });
});

describe('gapRead', () => {
  const s = {
    yes_bid_cents: 59,
    yes_ask_cents: 60,
    seconds_to_close: 600,
    spot: 48100,
    strike: 48000,
  };
  it('buys a favourite the chart, pulled halfway to the market, rates 8c over the ask plus fee', () => {
    const g = gapRead({ ...s, chart_prob: 0.9 });
    const p = 0.595 + 0.5 * (0.9 - 0.595);
    expect(g).toMatchObject({ side: 'yes', askCents: 60, buys: true });
    expect(g?.edgeCents).toBeCloseTo((p - 0.6 - 0.07 * 0.6 * 0.4) * 100);
  });
  it('skips under the bar, outside the time, near the strike, or with no chart reading', () => {
    expect(gapRead({ ...s, chart_prob: 0.75 })?.buys).toBe(false);
    expect(gapRead({ ...s, chart_prob: 0.95, seconds_to_close: 780 })?.buys).toBe(false);
    expect(gapRead({ ...s, chart_prob: 0.95, strike: 48080 })?.buys).toBe(false);
    expect(gapRead({ ...s, chart_prob: null })).toBeNull();
  });
  it('reads the DOWN side from the yes bid', () => {
    const g = gapRead({
      ...s,
      yes_bid_cents: 30,
      yes_ask_cents: 31,
      chart_prob: 0.05,
    });
    expect(g).toMatchObject({ side: 'no', askCents: 70, buys: true });
  });
});

describe('headToHead', () => {
  const w = (result: 'yes' | 'no', c: number, mid: number): PredictionWindow => ({
    ticker: `${result}${c}${mid}`,
    closeTime: '2026-12-09T08:00:00Z',
    result,
    calls: { 10: { p: 0.5, c, bid: mid - 1, ask: mid + 1, spot: null, strike: null } },
  });
  it('scores the chart model and the market on the same calls', () => {
    const h = headToHead([w('yes', 0.7, 40), w('no', 0.3, 60), w('yes', 0.6, 60)]);
    expect(h).toMatchObject({
      calls: 3,
      chartRight: 3,
      marketRight: 1,
      disagreed: 2,
      chartWonDisagreements: 2,
    });
  });
});

describe('winProfitCents', () => {
  it('is the payout if the bet wins, less stake and fee', () => {
    expect(winProfitCents({ count: 156, costCents: 10140, feeCents: 249 })).toBe(5211);
    expect(winProfitCents({ count: 5, costCents: 450, feeCents: 4 })).toBe(46);
    expect(winProfitCents({ count: null, costCents: 0, feeCents: 0 })).toBeNull();
  });
});
