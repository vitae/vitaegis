import { describe, expect, it } from 'vitest';
import { parseLimit, winCents } from './BuyPanel';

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
