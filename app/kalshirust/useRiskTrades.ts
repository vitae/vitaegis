'use client';

import { useEffect, useState } from 'react';
import type { Trade } from '@/lib/kalshirust';

const POLL_MS = 15_000;

export const isRisk = (t: Trade) => t.id.startsWith('risk-');

/** The Risk account's paper bets for the trade table, ids prefixed so the table can tell them from the paper account's. */
export function useRiskTrades(): Trade[] {
  const [trades, setTrades] = useState<Trade[]>([]);
  useEffect(() => {
    let dead = false;
    const load = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/kalshirust/risk-trades', { cache: 'no-store' });
        if (!res.ok || dead) return;
        const body = (await res.json()) as { trades?: Trade[] };
        if (dead) return;
        setTrades((body.trades ?? []).map((t) => ({ ...t, id: `risk-${t.id}` })));
      } catch {}
    };
    void load();
    const timer = window.setInterval(load, POLL_MS);
    return () => {
      dead = true;
      window.clearInterval(timer);
    };
  }, []);
  return trades;
}
