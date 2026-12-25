'use client';

import { useEffect, useState } from 'react';
import type { Trade } from '@/lib/kalshirust';

const POLL_MS = 3_000;

export const isVps = (t: Trade) => t.id.startsWith('vps-');

export function useVpsTrades(): Trade[] {
  const [trades, setTrades] = useState<Trade[]>([]);
  useEffect(() => {
    let dead = false;
    const load = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/kalshirust/kalshi-vps', { cache: 'no-store' });
        if (!res.ok || dead) return;
        const body = (await res.json()) as { trades?: Trade[]; paperTrades?: Trade[] };
        if (dead) return;
        setTrades(
          [...(body.trades ?? []), ...(body.paperTrades ?? [])]
            .filter((t) => t.source !== 'manual')
            .map((t) => ({ ...t, id: `vps-${t.id}` })),
        );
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
