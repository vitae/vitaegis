'use client';

// The NFL tracker: large NFL trades from Kalshi's public feed as they happen, scored as paper copies; the most traded
// NFL combos with what a $100 bet makes; and how our own leg and combo ratings did once Kalshi settled them.

import { useEffect, useState } from 'react';
import { followProfit } from '@/lib/kalshirust-nfl';
import type { NflRecord } from '@/lib/kalshirust-nfl-server';
import { hst, pct, Stat, SubHead, Td, Th } from './ui';

const POLL_MS = 30_000;
const c = (x: number) => `${x < 0.01 ? (x * 100).toFixed(2) : Math.round(x * 100)}¢`;
const perDollar = (x: number | null) =>
  x == null ? '—' : `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`;
const dollars = (x: number | null) =>
  x == null
    ? '—'
    : `${x >= 0 ? '+' : '−'}$${Math.abs(x).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
const signTone = (x: number | null) =>
  x == null ? 'text-white/60' : x >= 0 ? 'text-vitae-green' : 'text-vitae-red';

function RecordStat({ label, r, sub }: { label: string; r: NflRecord['follow']; sub: string }) {
  return (
    <Stat
      label={label}
      value={r.settled ? `${r.won} of ${r.settled}` : '—'}
      toneClass={signTone(r.perDollar)}
      sub={
        r.settled
          ? `${pct(r.won / r.settled)} won · avg price ${c(r.avgPrice ?? 0)} · ${perDollar(r.perDollar)} per $1`
          : sub
      }
    />
  );
}

function Outcome({ result, side }: { result: string | null | undefined; side?: string }) {
  if (result !== 'yes' && result !== 'no') return <span className="text-white/60">open</span>;
  const won = (side ?? 'yes') === result;
  return (
    <span className={won ? 'text-vitae-green' : 'text-vitae-red'}>{won ? 'WON' : 'LOST'}</span>
  );
}

export default function NflTracker() {
  const [rec, setRec] = useState<NflRecord | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/nfl/record');
        const body = (await res.json()) as NflRecord & { error?: string };
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        if (alive) {
          setRec(body);
          setError('');
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Could not load the NFL record.');
      }
    };
    void load();
    const poll = window.setInterval(() => void load(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(poll);
    };
  }, []);

  if (!rec) return <p className="text-sm text-white/60">{error || 'Loading the record…'}</p>;
  const settledCombos = rec.combos.filter((x) => x.won != null);

  return (
    <div className="space-y-8">
      {error && <p className="text-sm text-vitae-red">{error}</p>}
      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        <RecordStat
          label="Paper copies of big trades"
          r={rec.follow}
          sub="scored once each market settles (last 7 days)"
        />
        <RecordStat
          label="Our value legs"
          r={rec.value}
          sub="legs 3¢+ under our chance at kickoff, once settled"
        />
        <RecordStat
          label="Every leg we rated"
          r={rec.allLegs}
          sub="each rated leg at its kickoff price, once settled"
        />
        <Stat
          label="Our combos settled"
          value={
            settledCombos.length
              ? `${settledCombos.filter((x) => x.won).length} of ${settledCombos.length}`
              : '—'
          }
          sub="the ladder as it stood at its first kickoff"
        />
      </div>

      <div>
        <SubHead>Most traded NFL combos on Kalshi, and a $100 bet on each</SubHead>
        {rec.popular.length === 0 ? (
          <p className="mt-3 text-sm text-white/60">
            No NFL combo has traded since the tracker started. Combos show here as soon as one
            trades on Kalshi.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th right>#</Th>
                  <Th>Legs</Th>
                  <Th right>Contracts traded</Th>
                  <Th right>Price</Th>
                  <Th right>$100 pays if it lands</Th>
                  <Th right>Our chance</Th>
                  <Th right>Expected on $100</Th>
                  <Th right>Result</Th>
                </tr>
              </thead>
              <tbody>
                {rec.popular.map((x, i) => (
                  <tr key={x.ticker} className="border-t border-white/5 align-top">
                    <Td right>{i + 1}</Td>
                    <Td className="whitespace-normal">
                      <div className="flex min-w-[18rem] flex-wrap gap-1">
                        {x.legs.map((l) => (
                          <span
                            key={l.ticker}
                            title={`${l.ticker}${l.p != null ? ` · our chance ${pct(l.p)}` : ''}`}
                            className={`rounded border px-1.5 py-0.5 text-[11px] ${
                              l.result === l.side
                                ? 'border-vitae-green/50 text-vitae-green'
                                : l.result === 'yes' || l.result === 'no'
                                  ? 'border-vitae-red/60 text-vitae-red'
                                  : 'border-white/20 text-white/80'
                            }`}
                          >
                            {l.side === 'no' ? 'NOT ' : ''}
                            {l.label ?? l.ticker}
                            {l.p != null && <span className="ml-1 text-white/50">{pct(l.p)}</span>}
                          </span>
                        ))}
                      </div>
                    </Td>
                    <Td right>{Math.round(x.volume).toLocaleString('en-US')}</Td>
                    <Td right>{x.price == null ? '—' : c(x.price)}</Td>
                    <Td right className="text-vitae-green">
                      {dollars(x.ifWins)}
                    </Td>
                    <Td right>{pct(x.chance, x.chance != null && x.chance < 0.1 ? 1 : 0)}</Td>
                    <Td right className={signTone(x.expected)}>
                      {dollars(x.expected)}
                    </Td>
                    <Td right>
                      <Outcome result={x.result} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <SubHead>Paper copies by price paid</SubHead>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-white/60">
              <tr>
                <Th>Price paid</Th>
                <Th right>Settled</Th>
                <Th right>Won</Th>
                <Th right>Avg price</Th>
                <Th right>Per $1 copied</Th>
              </tr>
            </thead>
            <tbody>
              {rec.followByPrice.map(({ label, record: r }) => (
                <tr key={label} className="border-t border-white/5">
                  <Td>{label}</Td>
                  <Td right>{r.settled}</Td>
                  <Td right>{r.settled ? pct(r.won / r.settled) : '—'}</Td>
                  <Td right>{r.avgPrice == null ? '—' : c(r.avgPrice)}</Td>
                  <Td right className={signTone(r.perDollar)}>
                    {perDollar(r.perDollar)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <SubHead>Big NFL trades as they happen ($250+ paid, newest first)</SubHead>
        {rec.trades.length === 0 ? (
          <p className="mt-3 text-sm text-white/60">
            No big NFL trades recorded yet. The feed is read every minute.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Time (HST)</Th>
                  <Th>Market</Th>
                  <Th>Bought</Th>
                  <Th right>Price</Th>
                  <Th right>Contracts</Th>
                  <Th right>Paid</Th>
                  <Th right>Result</Th>
                  <Th right>Paper copy, per $1</Th>
                </tr>
              </thead>
              <tbody>
                {rec.trades.map((t) => {
                  const done = t.result === 'yes' || t.result === 'no';
                  const p = done ? followProfit(t.side, t.price, t.result!) : null;
                  return (
                    <tr key={t.trade_id} className="border-t border-white/5">
                      <Td>{hst(t.ts, true)}</Td>
                      <Td className="whitespace-normal" title={t.ticker}>
                        {t.title ?? t.ticker}
                      </Td>
                      <Td className={t.side === 'yes' ? 'text-vitae-green' : 'text-vitae-red'}>
                        {t.side.toUpperCase()}
                      </Td>
                      <Td right>{c(t.price)}</Td>
                      <Td right>{Math.round(t.contracts).toLocaleString('en-US')}</Td>
                      <Td right>${Math.round(t.notional).toLocaleString('en-US')}</Td>
                      <Td right>
                        <Outcome result={t.result} side={t.side} />
                      </Td>
                      <Td right className={signTone(p)}>
                        {perDollar(p)}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="grid gap-8 lg:grid-cols-2">
        <div>
          <SubHead>Our stats chance against what landed</SubHead>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Rated</Th>
                  <Th right>Legs</Th>
                  <Th right>Avg rating</Th>
                  <Th right>Landed</Th>
                </tr>
              </thead>
              <tbody>
                {rec.calibration.map((b) => (
                  <tr key={b.from} className="border-t border-white/5">
                    <Td>
                      {pct(b.from)}-{pct(b.to)}
                    </Td>
                    <Td right>{b.n}</Td>
                    <Td right>{pct(b.rated)}</Td>
                    <Td right>{pct(b.landed)}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div>
          <SubHead>Our combo ladder by week</SubHead>
          {rec.combos.length === 0 ? (
            <p className="mt-3 text-sm text-white/60">No combos saved yet.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-white/60">
                  <tr>
                    <Th>Week</Th>
                    <Th right>Legs</Th>
                    <Th right>Chance</Th>
                    <Th right>Price</Th>
                    <Th right>Result</Th>
                  </tr>
                </thead>
                <tbody>
                  {rec.combos.map((x) => (
                    <tr key={x.id} className="border-t border-white/5">
                      <Td>{x.week}</Td>
                      <Td right className="whitespace-normal">
                        <span title={x.labels.join(' · ')}>{x.n_legs}</span>
                      </Td>
                      <Td right>{pct(x.chance)}</Td>
                      <Td right>{c(x.price)}</Td>
                      <Td right>
                        <Outcome result={x.won == null ? null : x.won ? 'yes' : 'no'} />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <p className="max-w-3xl text-xs leading-relaxed text-white/50">
        Big trades and combo volume come from Kalshi&apos;s public trade feed, read every minute. It
        shows the side, price and size of every trade but not who made it. A paper copy is what $1
        bought at the same price would have made once the market settled. &quot;$100 pays&quot; is
        profit before fees if every leg lands; &quot;Expected&quot; weighs that by our chance for
        each leg (shown only when we rated every leg). Records, not bets: nothing here places an
        order.
      </p>
    </div>
  );
}
