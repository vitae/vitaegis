'use client';

import { useEffect, useState } from 'react';
import type { Trade } from '@/lib/kalshirust';

const POLL_MS = 3_000;

export const isVps = (t: Trade) => t.id.startsWith('vps-');

export function useVpsTrades(): { trades: Trade[]; live: boolean } {
  const [trades, setTrades] = useState<Trade[]>([]);
  const [live, setLive] = useState(false);
  useEffect(() => {
    let dead = false;
    const load = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/kalshirust/kalshi-vps', { cache: 'no-store' });
        if (!res.ok || dead) return;
        const body = (await res.json()) as {
          trades?: Trade[];
          paperTrades?: Trade[];
          live?: boolean;
        };
        if (dead) return;
        setLive(body.live === true);
        setTrades(
          // Real bets only: this host's paper bets repeat the Hermes bot's paper bets, which the HUD already lists once.
          (body.trades ?? [])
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
  return { trades, live };
}
