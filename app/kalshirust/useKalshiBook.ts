'use client';

// Kalshi's book for the current window, read every second through /api/kalshirust/book, so the buy
// buttons show the price an order would pay now rather than the bot's last heartbeat.

import { useEffect, useState } from 'react';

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

const BOOK_MS = 1000;

/** The window's live book, refreshed every second while the page is visible; null until the first
 *  answer and whenever the ticker changes. A failed read keeps the last book. */
export function useKalshiBook(ticker: string | null): KalshiBook | null {
  const [book, setBook] = useState<KalshiBook | null>(null);
  useEffect(() => {
    setBook(null);
    if (!ticker) return;
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try {
          const res = await fetch(`/api/kalshirust/book?ticker=${encodeURIComponent(ticker)}`, {
            cache: 'no-store',
          });
          if (res.ok) {
            const body = (await res.json()) as Omit<KalshiBook, 'at'>;
            if (!stopped && body.ticker === ticker) setBook({ ...body, at: Date.now() });
          }
        } catch {
          /* keep the last book */
        }
      }
      if (!stopped) timer = window.setTimeout(() => void tick(), BOOK_MS);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [ticker]);
  return book;
}
