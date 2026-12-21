import { describe, expect, it } from 'vitest';
import type { KalshirustEvent } from '@/lib/kalshirust';
import { pushedBook } from './useKalshiBook';

const live = (q: Partial<KalshirustEvent>) => ({
  quote: { ticker: 'A', ...q } as KalshirustEvent,
  at: 5,
});

describe('pushedBook', () => {
  it('reads both sides off the pushed quote', () => {
    const q = live({ yes_bid_cents: 40, yes_ask_cents: 42, no_ask_cents: 60, no_bid_cents: 58 });
    expect(pushedBook(q, 'A')).toEqual({
      ticker: 'A',
      yesAsk: 42,
      yesBid: 40,
      noAsk: 60,
      noBid: 58,
      at: 5,
    });
  });

  it('is null for another window, or before the book has a price', () => {
    expect(pushedBook(live({ yes_bid_cents: 40 }), 'B')).toBeNull();
    expect(pushedBook(live({ yes_bid_cents: null, yes_ask_cents: null }), 'A')).toBeNull();
    expect(pushedBook(null, 'A')).toBeNull();
  });
});
