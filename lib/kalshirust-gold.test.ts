import { describe, expect, it } from 'vitest';
import { goldBoard } from './kalshirust-gold';

const open = {
  ticker: 'KXGOLD15M-26DEC080345-45',
  close_time: '2026-12-08T08:45:00Z',
  floor_strike: 3780.47,
  yes_ask_dollars: '0.5300',
  no_ask_dollars: '0.4800',
  volume_fp: '4827.22',
};
const settled = (close: string, strike: number, settle: string, result: string) => ({
  ticker: 'KXGOLD15M-' + close,
  close_time: close,
  floor_strike: strike,
  expiration_value: settle,
  result,
});

describe('goldBoard', () => {
  it('reads the open window in cents and the closed ones newest first', () => {
    const b = goldBoard(open, [
      settled('2026-12-08T08:15:00Z', 3781.44, '3781.06', 'no'),
      settled('2026-12-08T08:30:00Z', 3781.06, '3780.47', 'no'),
      settled('2026-12-08T08:00:00Z', 3779.9, '3781.44', 'yes'),
    ]);
    expect(b.open).toEqual({
      ticker: 'KXGOLD15M-26DEC080345-45',
      closeTime: '2026-12-08T08:45:00Z',
      strike: 3780.47,
      upAskCents: 53,
      downAskCents: 48,
      volume: 4827.22,
    });
    expect(b.closed.map((w) => w.settle)).toEqual([3780.47, 3781.06, 3781.44]);
    expect(b.ups).toBe(1);
  });

  it('drops windows Kalshi has not settled and survives a shut market', () => {
    const b = goldBoard(null, [settled('2026-12-08T08:30:00Z', 3781.06, '', '')]);
    expect(b.open).toBeNull();
    expect(b.closed).toEqual([]);
    expect(b.ups).toBe(0);
  });
});
