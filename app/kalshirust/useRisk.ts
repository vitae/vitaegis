'use client';

import { useEffect, useState } from 'react';
import type { RiskBet } from '@/lib/kalshirust-risk';

const RISK_MS = 15_000;

/** The Risk account's extra paper bets: RISK mode's projected Forecast bets, and Analog's and Dip Rule's own. */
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
