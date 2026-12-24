'use client';

import { useEffect, useState } from 'react';

export interface RiskBet {
  ticker: string;
  closeTime: string;
  side: 'yes' | 'no';
  sigma: number;
  secsLeft: number;
  priceCents: number;
  count: number;
  costCents: number;
  won: boolean;
  pnlCents: number;
}

const RISK_MS = 15_000;

/** The extra paper bets RISK mode would have placed, projected from the stored window scores and book. */
export function useRiskBets(): RiskBet[] | null {
  const [bets, setBets] = useState<RiskBet[] | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/risk');
        const body = (await res.json()) as { bets?: RiskBet[] };
        if (alive && res.ok && body.bets) setBets(body.bets);
      } catch {
        /* keep the last list */
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), RISK_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);
  return bets;
}
