import { describe, expect, it } from 'vitest';
import {
  botCall,
  lockedFrom,
  marketCall,
  predictionWindowFromRow,
  scoreByMinute,
  type PredictionWindow,
} from './kalshirust-predictions';

const point = (p: number | null, mid = 50) => ({
  p,
  bid: mid - 1,
  ask: mid + 1,
  spot: 1,
  strike: 1,
});

const win = (
  result: 'yes' | 'no' | null,
  ps: Record<number, number | null>,
  closeTime = '2026-12-09T06:00:00Z',
): PredictionWindow => ({
  ticker: `T-${closeTime}-${result}`,
  closeTime,
  result,
  calls: Object.fromEntries(
    Object.entries(ps).map(([m, p]) => [Number(m), point(p, p == null ? 50 : p * 100)]),
  ),
});

describe('calls', () => {
  it('reads over 50% as up, under as down, and 50% or missing as no call', () => {
    expect(botCall(point(0.6))).toBe('up');
    expect(botCall(point(0.4))).toBe('down');
    expect(botCall(point(0.5))).toBeNull();
    expect(botCall(point(null))).toBeNull();
    expect(botCall(undefined)).toBeNull();
  });

  it('reads the market favourite from the mid price', () => {
    expect(marketCall(point(null, 60))).toBe('up');
    expect(marketCall(point(null, 40))).toBe('down');
    expect(marketCall(point(null, 50))).toBeNull();
    expect(marketCall({ p: null, bid: null, ask: 40, spot: null, strike: null })).toBeNull();
  });
});

describe('scoreByMinute', () => {
  it('scores settled windows only, per minute left', () => {
    const rows = scoreByMinute([
      win('yes', { 10: 0.6, 5: 0.9 }),
      win('no', { 10: 0.6, 5: 0.2 }),
      win(null, { 10: 0.6, 5: 0.9 }),
    ]);
    const at10 = rows.find((r) => r.mins === 10)!;
    const at5 = rows.find((r) => r.mins === 5)!;
    expect(at10).toMatchObject({ windows: 2, botRight: 1, botPct: 0.5 });
    expect(at5).toMatchObject({ windows: 2, botRight: 2, botPct: 1, marketPct: 1 });
    expect(rows.find((r) => r.mins === 14)!.botPct).toBeNull();
    expect(rows.map((r) => r.mins)).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5]);
  });

  it('drops windows closing before the cut-off', () => {
    const rows = scoreByMinute(
      [
        win('yes', { 5: 0.9 }, '2026-12-08T00:00:00Z'),
        win('yes', { 5: 0.1 }, '2026-12-09T06:00:00Z'),
      ],
      Date.parse('2026-12-09T00:00:00Z'),
    );
    expect(rows.find((r) => r.mins === 5)).toMatchObject({ windows: 1, botRight: 0 });
  });
});

describe('lockedFrom', () => {
  it('finds the earliest minute from which every call through 5 minutes was right', () => {
    expect(lockedFrom(win('yes', { 9: 0.4, 8: 0.6, 7: 0.7, 6: 0.8, 5: 0.9 }))).toBe(8);
    expect(lockedFrom(win('yes', { 6: 0.8, 5: 0.4 }))).toBeNull();
    expect(lockedFrom(win(null, { 5: 0.9 }))).toBeNull();
  });
});

describe('predictionWindowFromRow', () => {
  it('parses numbers given as strings and keeps only minutes 14 to 5', () => {
    const w = predictionWindowFromRow({
      ticker: 'KXBTC15M-X',
      close_time: '2026-12-09T07:00:00Z',
      result: 'no',
      calls: {
        '5': { p: '0.2', bid: 19, ask: 21, spot: '47000.5', strike: 47100 },
        '3': { p: 0.1 },
      },
    });
    expect(w.result).toBe('no');
    expect(Object.keys(w.calls)).toEqual(['5']);
    expect(w.calls[5]).toEqual({ p: 0.2, c: null, bid: 19, ask: 21, spot: 47000.5, strike: 47100 });
  });
});

describe('chart model column', () => {
  it('scores the chart-only call where the bot wrote one', () => {
    const w: PredictionWindow = {
      ticker: 'T',
      closeTime: '2026-12-09T06:00:00Z',
      result: 'yes',
      calls: { 5: { p: 0.9, c: 0.4, bid: 89, ask: 91, spot: 1, strike: 1 } },
    };
    const at5 = scoreByMinute([w]).find((r) => r.mins === 5)!;
    expect(at5).toMatchObject({ chartWindows: 1, chartRight: 0, chartPct: 0, botPct: 1 });
    expect(scoreByMinute([w]).find((r) => r.mins === 6)!.chartPct).toBeNull();
  });
});
