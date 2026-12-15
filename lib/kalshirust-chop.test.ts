import { describe, expect, it } from 'vitest';
import {
  chopLabel,
  chopSummary,
  trendRecord,
  type ChopBet,
  type ChopWindow,
  type TrendBet,
} from './kalshirust-chop';

const t0 = Date.parse('2026-12-15T04:00:00Z');
const at = (i: number) => new Date(t0 + i * 900_000).toISOString();
const win = (i: number, crosses: number): ChopWindow => ({ close_time: at(i), crosses });
const bet = (i: number, won: boolean, account: 'live' | 'paper' = 'live'): ChopBet => ({
  close_time: at(i),
  account,
  won,
  pnl_cents: won ? 30 : -70,
  cost_cents: 70,
});

describe('chopLabel', () => {
  it('splits calm, normal and choppy on the hour average', () => {
    expect([1.5, 1.75, 2.5, 2.75].map(chopLabel)).toEqual(['calm', 'normal', 'normal', 'choppy']);
  });
});

describe('chopSummary', () => {
  it('labels the next window from the last hour and scores bets by the hour before their window', () => {
    const windows = [win(0, 1), win(1, 1), win(2, 2), win(3, 2), win(4, 6), win(5, 4)];
    const out = chopSummary(
      windows,
      [bet(4, true), bet(5, false), bet(6, true, 'paper'), bet(2, true)],
      t0 + 5 * 900_000 + 60_000,
    );
    expect(out.hourAvg).toBe((2 + 2 + 6 + 4) / 4);
    expect(out.label).toBe('choppy');
    expect(out.normalAvg).toBeCloseTo(16 / 6);
    expect(out.score.map((r) => [r.account, r.label, r.bets, r.wins, r.pnlCents])).toEqual([
      ['live', 'calm', 1, 1, 30],
      ['live', 'choppy', 1, 0, -70],
      ['paper', 'choppy', 1, 1, 30],
    ]);
  });

  it('labels each window by the hour before it, the open one included', () => {
    const windows = [win(0, 1), win(1, 1), win(2, 2), win(3, 2), win(4, 6), win(5, 4)];
    const out = chopSummary(windows, [], t0 + 5 * 900_000 + 60_000);
    expect(out.labels).toEqual({
      [t0 + 4 * 900_000]: 'calm',
      [t0 + 5 * 900_000]: 'choppy',
      [t0 + 6 * 900_000]: 'choppy',
    });
  });

  it('gives no label when an hour window is missing', () => {
    expect(chopSummary([win(0, 1), win(2, 1)], [], t0 + 3 * 900_000).label).toBeNull();
  });
});

describe('trendRecord', () => {
  const moved = (i: number, delta: number): ChopWindow => ({
    close_time: at(i),
    crosses: 0,
    open_spot: 100_000,
    close_spot: 100_000 + delta,
  });
  const fb = (i: number, side: 'yes' | 'no', won: boolean): TrendBet => ({
    close_time: at(i),
    side,
    won,
    pnl_cents: won ? 25 : -75,
    cost_cents: 75,
  });

  it('splits fitted bets by whether they went with the 3 windows before', () => {
    const windows = [moved(0, 50), moved(1, -20), moved(2, 40), moved(3, -200)];
    const out = trendRecord(windows, [
      fb(3, 'yes', true),
      fb(3, 'no', false),
      fb(4, 'no', true),
      fb(9, 'yes', true),
    ]);
    expect(out.map((r) => [r.withTrend, r.bets, r.wins, r.pnlCents])).toEqual([
      [true, 2, 2, 50],
      [false, 1, 0, -75],
    ]);
  });

  it('reports the move before the next close', () => {
    const windows = [moved(0, 10), moved(1, 20), moved(2, -5)];
    expect(chopSummary(windows, [], t0 + 2 * 900_000 + 1).trendDollars).toBe(25);
  });
});
