'use client';

// Paper bets on Kalshi's other Bitcoin markets (hourly, daily, yearly). Paper only: no order is placed.

import { useEffect, useState } from 'react';
import { dollars, signedDollars } from '@/lib/kalshirust';
import { hst, Stat, Td, Th, tone } from './ui';

const POLL_MS = 30_000;

interface Bet {
  id: number;
  placed_at: string;
  market: string;
  ticker: string;
  pick: string;
  price_cents: number | string;
  contracts: number;
  if_win_cents: number;
  if_lose_cents: number;
  settles_at: string | null;
  result: 'open' | 'won' | 'lost';
  pnl_cents: number | null;
  note: string | null;
}

export default function OtherPaper() {
  const [bets, setBets] = useState<Bet[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async (fresh = false) => {
      try {
        const res = await fetch(
          fresh ? `/api/kalshirust/other-paper?fresh=${Date.now()}` : '/api/kalshirust/other-paper',
        );
        const body = (await res.json()) as { bets?: Bet[]; error?: string };
        if (!alive) return;
        if (!res.ok || !body.bets) setError(body.error ?? `HTTP ${res.status}`);
        else {
          setBets(body.bets);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    const id = setInterval(() => void load(), POLL_MS);
    const onPush = () => void load(true);
    window.addEventListener('kalshirust-refresh', onPush);
    return () => {
      alive = false;
      clearInterval(id);
      window.removeEventListener('kalshirust-refresh', onPush);
    };
  }, []);

  if (error) return <p className="text-sm text-vitae-red">{error}</p>;
  if (!bets) return <p className="text-sm text-white/60">Loading…</p>;
  if (bets.length === 0) return <p className="text-sm text-white/60">No paper bets yet.</p>;

  const settled = bets.filter((b) => b.result !== 'open');
  const wins = settled.filter((b) => b.result === 'won').length;
  const pnl = settled.reduce((a, b) => a + (b.pnl_cents ?? 0), 0);
  const open = bets.filter((b) => b.result === 'open');
  const stake = open.reduce((a, b) => a + Math.abs(b.if_lose_cents), 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label="Paper profit so far"
          value={signedDollars(pnl)}
          toneClass={tone(pnl)}
          sub={`${settled.length} settled · ${wins} won, ${settled.length - wins} lost`}
        />
        <Stat
          label="Still open"
          value={String(open.length)}
          toneClass="text-vitae-orange"
          sub={`${dollars(stake)} of pretend money riding`}
        />
        <Stat
          label="Bets placed"
          value={String(bets.length)}
          sub="about $100 each, taker fee included"
        />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-sm">
          <thead className="text-left text-[10px] uppercase tracking-[0.15em] text-white/50">
            <tr>
              <Th>Placed</Th>
              <Th>Market</Th>
              <Th>Pick</Th>
              <Th right>Price</Th>
              <Th right>Contracts</Th>
              <Th right>If it wins</Th>
              <Th right>If it loses</Th>
              <Th>Settles</Th>
              <Th right>Result</Th>
              <Th right>P&amp;L</Th>
            </tr>
          </thead>
          <tbody>
            {bets.map((b) => (
              <tr key={b.id} className="border-t border-white/5 text-vitae-orange">
                <Td className="text-vitae-orange/80">{hst(b.placed_at, true)}</Td>
                <Td title={b.ticker}>{b.market}</Td>
                <Td className="font-semibold">{b.pick}</Td>
                <Td right>{`${Number(b.price_cents)}¢`}</Td>
                <Td right>{b.contracts}</Td>
                <Td right className="text-vitae-green">
                  {signedDollars(b.if_win_cents)}
                </Td>
                <Td right className="text-vitae-red">
                  {signedDollars(b.if_lose_cents)}
                </Td>
                <Td className="text-vitae-orange/80">
                  {b.settles_at ? hst(b.settles_at, true) : '—'}
                </Td>
                <Td right>
                  {b.result === 'open' ? (
                    <span className="text-vitae-orange/70">open</span>
                  ) : (
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${b.result === 'won' ? 'bg-vitae-green/15 text-vitae-green' : 'bg-vitae-red/15 text-vitae-red'}`}
                    >
                      {b.result === 'won' ? 'WON' : 'LOST'}
                    </span>
                  )}
                </Td>
                <Td right className={`font-semibold ${tone(b.pnl_cents)}`}>
                  {b.pnl_cents == null ? '—' : signedDollars(b.pnl_cents)}
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
