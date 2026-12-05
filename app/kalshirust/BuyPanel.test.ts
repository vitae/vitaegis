import { describe, expect, it } from 'vitest';
import { winCents } from './BuyPanel';

describe('winCents', () => {
  it('is the payout on the contracts a stake buys, less the fee', () => {
    expect(winCents(5, 63)).toBe(7 * 37 - 12);
    expect(winCents(20, 96)).toBe(20 * 4 - 6);
    expect(winCents(10, 50)).toBe(19 * 50 - 34);
  });
  it('is unknown without a tradable price', () => {
    expect(winCents(5, null)).toBeNull();
    expect(winCents(5, 100)).toBeNull();
  });
});
