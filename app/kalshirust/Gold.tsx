'use client';

// Kalshi's 15-minute gold market on paper: the open window's prices and how the last windows closed.
// The bot records the same market to gold_quotes.jsonl and gold_closes.jsonl; it places no gold order.

import { useEffect, useState } from 'react';
import type { GoldBoard } from '@/lib/kalshirust-gold';
import { cents, hst, Stat, SubHead, Td, Th, TickerLink, usd } from './ui';

const POLL_MS = 30_000;

export default function Gold() {
  const [board, setBoard] = useState<GoldBoard | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/gold');
        const body = (await res.json()) as GoldBoard & { error?: string };
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        if (alive) {
          setBoard(body);
          setError('');
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Could not load the gold market.');
      }
    };
    void load();
    const poll = window.setInterval(() => void load(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(poll);
    };
  }, []);

  if (!board) return <p className="text-sm text-white/60">{error || 'Loading…'}</p>;
  const { open, closed, ups } = board;

  return (
    <div className="space-y-6">
      {error && <p className="text-sm text-vitae-red">{error}</p>}
      <div className="grid grid-cols-2 gap-2 sm:gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Open window"
          value={open ? 'closes ' + hst(open.closeTime) : 'shut'}
          sub={open ? open.ticker : 'gold trades weekdays only'}
        />
        <Stat
          label="Price to beat"
          value={usd(open?.strike ?? null)}
          sub="the last window's settle"
        />
        <Stat
          label="UP / DOWN ask"
          value={open ? cents(open.upAskCents) + ' / ' + cents(open.downAskCents) : '—'}
          sub={
            open?.volume != null
              ? Math.round(open.volume).toLocaleString('en-US') + ' contracts traded'
              : undefined
          }
        />
        <Stat
          label={'Closed UP, last ' + closed.length}
          value={closed.length ? ups + ' of ' + closed.length : '—'}
          sub="gold settled above the price to beat"
        />
      </div>

      <div>
        <SubHead>Closed windows, newest first</SubHead>
        {closed.length === 0 ? (
          <p className="mt-3 text-sm text-white/60">No settled gold window to show.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Closed (HST)</Th>
                  <Th>Window</Th>
                  <Th right>Price to beat</Th>
                  <Th right>Settled</Th>
                  <Th right>Move</Th>
                  <Th right>Result</Th>
                </tr>
              </thead>
              <tbody>
                {closed.map((w) => (
                  <tr key={w.ticker} className="border-t border-white/5">
                    <Td>{hst(w.closeTime)}</Td>
                    <Td>
                      <TickerLink ticker={w.ticker} />
                    </Td>
                    <Td right>{usd(w.strike)}</Td>
                    <Td right>{usd(w.settle)}</Td>
                    <Td right>
                      {w.settle == null
                        ? '—'
                        : (w.settle >= w.strike ? '+' : '−') +
                          '$' +
                          Math.abs(w.settle - w.strike).toFixed(2)}
                    </Td>
                    <Td right>
                      <span className={w.result === 'yes' ? 'text-vitae-green' : 'text-vitae-red'}>
                        {w.result === 'yes' ? 'UP' : 'DOWN'}
                      </span>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
