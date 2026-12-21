'use client';

// Kalshi's book for the current window: the bot's pushed quote, several a second. When the channel is
// down or the pushes stop, it is read through /api/kalshirust/book instead, twice a second.

import { useEffect, useMemo, useState } from 'react';
import { recordLatency } from '@/lib/latency-probe';
import { liveQuote, useLiveQuote, type LiveQuote } from './liveQuote';

export interface KalshiBook {
  ticker: string;
  yesAsk: number | null;
  yesBid: number | null;
  noAsk: number | null;
  noBid: number | null;
  /** When the browser received it. */
  at: number;
}

const BOOK_MS = 500;
const BACKOFF_MS = 3000;
/** A pushed quote older than this no longer stands in for reading the book. */
export const PUSH_STALE_MS = 2000;

export function pushedBook(live: LiveQuote | null, ticker: string | null): KalshiBook | null {
  const q = live?.quote;
  if (!q || !ticker || q.ticker !== ticker) return null;
  if (q.yes_ask_cents == null && q.yes_bid_cents == null) return null;
  return {
    ticker,
    yesAsk: q.yes_ask_cents ?? null,
    yesBid: q.yes_bid_cents ?? null,
    noAsk: q.no_ask_cents ?? null,
    noBid: q.no_bid_cents ?? (q.yes_ask_cents == null ? null : 100 - q.yes_ask_cents),
    at: live.at,
  };
}

/** The window's live book, null until the first answer and whenever the ticker changes. A failed read
 *  keeps the last book. */
export function useKalshiBook(ticker: string | null): KalshiBook | null {
  const live = useLiveQuote();
  const [polled, setPolled] = useState<KalshiBook | null>(null);
  useEffect(() => {
    setPolled(null);
    if (!ticker) return;
    let stopped = false;
    let timer: number | undefined;
    let wait = BOOK_MS;
    const tick = async () => {
      wait = BOOK_MS;
      const pushed = pushedBook(liveQuote(), ticker);
      const fresh = pushed != null && Date.now() - pushed.at <= PUSH_STALE_MS;
      if (!fresh && document.visibilityState === 'visible') {
        try {
          const sent = performance.now();
          const res = await fetch(`/api/kalshirust/book?ticker=${encodeURIComponent(ticker)}`, {
            cache: 'no-store',
          });
          if (!res.ok) wait = BACKOFF_MS;
          if (res.ok) {
            const body = (await res.json()) as Omit<KalshiBook, 'at'>;
            recordLatency('book', performance.now() - sent);
            if (!stopped && body.ticker === ticker) setPolled({ ...body, at: Date.now() });
          }
        } catch {
          wait = BACKOFF_MS;
        }
      }
      if (!stopped) timer = window.setTimeout(() => void tick(), wait);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [ticker]);
  return useMemo(() => {
    const pushed = pushedBook(live, ticker);
    return pushed && pushed.at >= (polled?.at ?? 0) ? pushed : polled;
  }, [live, ticker, polled]);
}
