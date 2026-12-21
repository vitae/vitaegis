'use client';

// Kalshi's book for the current window, read twice a second through /api/kalshirust/book, so the buy
// buttons show the price an order would pay now rather than the bot's last heartbeat.

import { useEffect, useState } from 'react';
import { recordLatency } from '@/lib/latency-probe';

export interface KalshiBook {
  ticker: string;
  yesAsk: number | null;
  yesBid: number | null;
  noAsk: number | null;
  noBid: number | null;
  status: string | null;
  /** When the browser received it. */
  at: number;
}

const BOOK_MS = 500;
const BACKOFF_MS = 3000;

/** The window's live book, refreshed twice a second while the page is visible; null until the first
 *  answer and whenever the ticker changes. A failed read keeps the last book. */
export function useKalshiBook(ticker: string | null): KalshiBook | null {
  const [book, setBook] = useState<KalshiBook | null>(null);
  useEffect(() => {
    setBook(null);
    if (!ticker) return;
    let stopped = false;
    let timer: number | undefined;
    let wait = BOOK_MS;
    const tick = async () => {
      wait = BOOK_MS;
      if (document.visibilityState === 'visible') {
        try {
          const sent = performance.now();
          const res = await fetch(`/api/kalshirust/book?ticker=${encodeURIComponent(ticker)}`, {
            cache: 'no-store',
          });
          if (!res.ok) wait = BACKOFF_MS;
          if (res.ok) {
            const body = (await res.json()) as Omit<KalshiBook, 'at'>;
            recordLatency('book', performance.now() - sent);
            if (!stopped && body.ticker === ticker) setBook({ ...body, at: Date.now() });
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
  return book;
}
