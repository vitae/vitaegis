import { describe, expect, it } from 'vitest';
import { holdings, parseLimit, winCents } from './BuyPanel';

describe('parseLimit', () => {
  it('takes whole cents from 1 to 99 and nothing else', () => {
    expect(parseLimit('40')).toBe(40);
    expect(parseLimit(' 7 ')).toBe(7);
    expect(parseLimit('')).toBeNull();
    expect(parseLimit('0')).toBeNull();
    expect(parseLimit('100')).toBeNull();
    expect(parseLimit('4.5')).toBeNull();
  });
});

describe('holdings', () => {
  const bought = [
    { side: 'yes' as const, count: 10, costCents: 600, feeCents: 17 },
    { side: 'yes' as const, count: 5, costCents: 350, feeCents: 8 },
    { side: null, count: 3, costCents: 100, feeCents: 1 },
  ];
  it('gives what a side brings at the bid, what was bet and what it pays', () => {
    expect(holdings(bought, { yes: 0, no: 0 }, { yes: 72, no: 25 })).toEqual([
      { side: 'yes', count: 15, betCents: 975, cashCents: 15 * 72 - 22, payoutCents: 1500 },
    ]);
  });
  it('drops what was already cashed out and scales the bet to what is left', () => {
    const [h] = holdings(bought, { yes: 12, no: 0 }, { yes: null, no: null });
    expect(h).toEqual({ side: 'yes', count: 3, betCents: 195, cashCents: null, payoutCents: 300 });
    expect(holdings(bought, { yes: 15, no: 0 }, { yes: 72, no: 25 })).toEqual([]);
  });
});

describe('winCents', () => {
  it('is the payout on the contracts a stake buys, less the fee', () => {
    expect(winCents(5, 63)).toBe(7 * 37 - 12);
    expect(winCents(20, 96)).toBe(20 * 4 - 6);
    expect(winCents(10, 50)).toBe(18 * 50 - 32);
  });
  it('sizes and pays a limit buy at the limit, whatever the ask is now', () => {
    expect(winCents(5, 63, 40)).toBe(12 * 60 - 21);
    expect(winCents(5, null, 40)).toBe(12 * 60 - 21);
  });
  it('is unknown without a tradable price', () => {
    expect(winCents(5, null)).toBeNull();
    expect(winCents(5, 100)).toBeNull();
  });
});
