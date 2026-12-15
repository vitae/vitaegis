import { describe, expect, it } from 'vitest';
import { EXAMPLES, breakevens, pnlAt, range, spreadsFor, walkPrices } from './ibkr-whitepaper';

const byId = (id: string) => EXAMPLES.find((e) => e.id === id)!;

describe('ibkr white paper examples', () => {
  it('bull put risks width minus credit', () => {
    const e = byId('bull-put');
    expect(range(e)).toEqual({ maxLoss: 350, maxGain: 150 });
    expect(breakevens(e)).toEqual([598.5]);
    expect(pnlAt(e, 610)).toBe(150);
  });

  it('iron condor is capped on both sides', () => {
    expect(range(byId('iron-condor'))).toEqual({ maxLoss: 325, maxGain: 175 });
  });

  it('butterfly risks only the debit', () => {
    expect(range(byId('butterfly'))).toEqual({ maxLoss: 220, maxGain: 780 });
  });

  it('long call has an open upside', () => {
    expect(range(byId('long-call'))).toEqual({ maxLoss: 640, maxGain: null });
  });

  it('sizes whole spreads inside the cap', () => {
    expect(spreadsFor(50_000, 0.01, 350)).toBe(1);
    expect(spreadsFor(50_000, 0.02, 350)).toBe(2);
    expect(spreadsFor(10_000, 0.01, 350)).toBe(0);
  });

  it('walks from mid to the limit for a credit', () => {
    expect(walkPrices(-1.505, -1.47, -1.48, 4)).toEqual([-1.5, -1.49, -1.48]);
  });
});
