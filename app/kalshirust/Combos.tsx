'use client';

// Paper combo bets on Kalshi's 15-minute crypto and metals markets, kept apart from the BTC windows above. The bot
// picks every market's favourite 2 minutes before the close and records a $1 paper bet on each combo per window, priced
// by a real quote it never accepts. Each leg shows whether it landed, so a missed combo shows which legs missed.

import { useEffect, useMemo, useState } from 'react';
import {
  COMBO_RULES,
  LIVE_RULES,
  type ComboBet,
  type ComboBoard,
  type ComboLeg,
} from '@/lib/kalshirust-combos';
import { cents, hst, pct, Stat, SubHead, Td, Th, tone, usd } from './ui';

const POLL_MS = 15_000;
const PAGE = 40;

const ruleLabel = (rule: string) => COMBO_RULES.find((r) => r.rule === rule)?.label ?? rule;
const signedUsd = (n: number | null) => (n == null ? '—' : (n >= 0 ? '+' : '−') + usd(Math.abs(n)));

function LegChip({ leg }: { leg: ComboLeg }) {
  const color =
    leg.hit === true
      ? 'border-vitae-green/50 text-vitae-green'
      : leg.hit === false
        ? 'border-vitae-red/60 text-vitae-red'
        : 'border-white/20 text-white/80';
  const title = [
    leg.ticker,
    `bet ${leg.side === 'yes' ? 'UP' : 'DOWN'} at ${Math.round(leg.ask * 100)}¢ (chance ${Math.round(leg.p * 100)}%)`,
    leg.strike != null ? `price to beat ${leg.strike}` : '',
    leg.settle != null ? `settled ${leg.settle}` : '',
    leg.hit == null ? 'waiting for the result' : leg.hit ? 'landed' : 'missed',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] ${color}`}
    >
      {leg.name}
      <span aria-hidden>{leg.side === 'yes' ? '▲' : '▼'}</span>
      <span className="sr-only">{leg.side === 'yes' ? 'UP' : 'DOWN'}</span>
      <span className="text-white/60">{Math.round(leg.ask * 100)}¢</span>
    </span>
  );
}

function Result({ bet }: { bet: ComboBet }) {
  if (bet.won == null) return <span className="text-white/60">open</span>;
  const right = bet.legs.filter((l) => l.hit).length;
  return (
    <span className={bet.won ? 'text-vitae-green' : 'text-vitae-red'}>
      {bet.won ? 'WON' : 'LOST'} {right}/{bet.legs.length}
    </span>
  );
}

export default function Combos() {
  const [board, setBoard] = useState<(ComboBoard & { asOf?: string }) | null>(null);
  const [error, setError] = useState('');
  const [rule, setRule] = useState<string>('any');
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/combos?days=3');
        const body = (await res.json()) as ComboBoard & { error?: string };
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        if (alive) {
          setBoard(body);
          setError('');
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Could not load the combos.');
      }
    };
    void load();
    const poll = window.setInterval(() => void load(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(poll);
    };
  }, []);

  const bets = useMemo(
    () => (board?.bets ?? []).filter((b) => rule === 'any' || b.rule === rule),
    [board, rule],
  );

  if (!board) return <p className="text-sm text-white/60">{error || 'Loading…'}</p>;
  const liveBets = board.bets.filter((b) => b.live);
  const shownRules = COMBO_RULES.filter(
    (r) => !r.label.includes('retired') || board.rules.some((x) => x.rule === r.rule),
  );

  return (
    <div className="space-y-8">
      {error && <p className="text-sm text-vitae-red">{error}</p>}

      <div
        className={`rounded-md border px-3 py-2 text-sm ${liveBets.length ? 'border-vitae-green/50 text-vitae-green' : 'border-white/15 text-white/70'}`}
      >
        {liveBets.length ? (
          <>
            Real money combo bets made: {liveBets.length}. Last: {ruleLabel(liveBets[0].rule)} at{' '}
            {hst(liveBets[0].placedAt, true)}, {usd(liveBets[0].stake)}
            {liveBets[0].won == null
              ? ', open'
              : liveBets[0].won
                ? `, won ${signedUsd(liveBets[0].pnl)}`
                : `, lost ${signedUsd(liveBets[0].pnl)}`}
            .
          </>
        ) : (
          <>
            No real money combo bet made yet: the bot only buys when a Kalshi maker quotes a fair
            price. Real-money bets show here and in green below.
          </>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        {shownRules.map(({ rule: r, label, about }) => {
          const rec = board.rules.find((x) => x.rule === r);
          return (
            <Stat
              key={r}
              label={label}
              value={rec && rec.settled ? `${rec.won} of ${rec.settled}` : '—'}
              toneClass={
                rec && rec.settled
                  ? rec.won === rec.settled
                    ? 'text-vitae-green'
                    : 'text-white'
                  : LIVE_RULES.has(r)
                    ? 'text-vitae-green'
                    : 'text-white/60'
              }
              sub={
                rec
                  ? `${pct(rec.settled ? rec.won / rec.settled : null)} right · P&L ${signedUsd(rec.settled ? rec.pnl : null)} · expected ${signedUsd(rec.expected)} · ${rec.avgLegs?.toFixed(1) ?? '—'} legs${rec.live ? ` · ${rec.live} real` : ''}`
                  : about
              }
            />
          );
        })}
      </div>

      <div>
        <SubHead>Every combo bet, newest first</SubHead>
        <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Combo type">
          {[{ rule: 'any', label: 'All combos' }, ...shownRules].map((r) => (
            <button
              key={r.rule}
              type="button"
              role="tab"
              aria-selected={rule === r.rule}
              onClick={() => {
                setRule(r.rule);
                setShown(PAGE);
              }}
              className={`rounded-md border px-2.5 py-1 text-[11px] uppercase tracking-[0.14em] ${
                rule === r.rule
                  ? 'border-vitae-cyan/70 text-vitae-cyan'
                  : 'border-white/15 text-white/60 hover:text-white'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        {bets.length === 0 ? (
          <p className="mt-3 text-sm text-white/60">
            No combo bets yet. The first ones come in 2 minutes before the next window closes.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Placed (HST)</Th>
                  <Th>Window closes</Th>
                  <Th>Combo</Th>
                  <Th>Bets (▲ UP, ▼ DOWN)</Th>
                  <Th right>Legs</Th>
                  <Th right>Price</Th>
                  <Th right>Chance</Th>
                  <Th right>Stake</Th>
                  <Th right>Expected earnings (if it wins)</Th>
                  <Th right>Expected (by chance)</Th>
                  <Th right>Result</Th>
                  <Th right>P&amp;L</Th>
                  <Th>Missing</Th>
                </tr>
              </thead>
              <tbody>
                {bets.slice(0, shown).map((b) => (
                  <tr key={b.id} className="border-t border-white/5 align-top">
                    <Td>
                      {hst(b.placedAt, true)}
                      {b.secsLeft != null && (
                        <span className="block text-white/60">{b.secsLeft}s left</span>
                      )}
                    </Td>
                    <Td>{hst(b.closeAt)}</Td>
                    <Td className={b.live ? 'font-semibold text-vitae-green' : 'text-vitae-cyan'}>
                      {ruleLabel(b.rule)}
                      {b.live ? (
                        <span className="mt-0.5 block text-[10px] uppercase tracking-[0.12em]">
                          Real money bet made
                        </span>
                      ) : (
                        <span className="mt-0.5 block text-[10px] text-white/50">paper</span>
                      )}
                    </Td>
                    <Td className="whitespace-normal">
                      <div className="flex min-w-[16rem] flex-wrap gap-1">
                        {b.legs.map((l) => (
                          <LegChip key={l.ticker} leg={l} />
                        ))}
                      </div>
                    </Td>
                    <Td right>
                      {b.legs.length}
                      {b.wanted > b.legs.length && (
                        <span className="text-white/60"> of {b.wanted}</span>
                      )}
                    </Td>
                    <Td
                      right
                      title={
                        b.pricedBy === 'quote'
                          ? `best of ${b.quotes} maker quotes`
                          : 'no maker quoted: the legs’ asks multiplied'
                      }
                    >
                      {cents(b.price * 100, 1)}
                      <span className="block text-white/60">
                        {b.pricedBy === 'quote' ? `quote (${b.quotes})` : 'legs ×'}
                      </span>
                    </Td>
                    <Td right>{pct(b.chance)}</Td>
                    <Td right>{usd(b.stake)}</Td>
                    <Td right className="text-vitae-cyan">
                      {signedUsd(b.ifWins)}
                    </Td>
                    <Td right className={tone(b.expected)}>
                      {signedUsd(b.expected)}
                    </Td>
                    <Td right>
                      <Result bet={b} />
                    </Td>
                    <Td right className={tone(b.pnl)}>
                      {signedUsd(b.pnl)}
                    </Td>
                    <Td className="whitespace-normal">
                      <div className="min-w-[8rem]">
                        {b.missed.length > 0 && (
                          <span className="text-vitae-red">Missed: {b.missed.join(', ')}</span>
                        )}
                        {b.dropped.length > 0 && (
                          <span className="block text-white/60" title={b.dropped.join('; ')}>
                            Left out: {b.dropped.map((d) => d.split(' ')[0]).join(', ')}
                          </span>
                        )}
                        {b.missed.length === 0 && b.dropped.length === 0 && (
                          <span className="text-white/60">—</span>
                        )}
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
            {bets.length > shown && (
              <button
                type="button"
                onClick={() => setShown((n) => n + PAGE)}
                className="mt-3 rounded-md border border-white/15 px-3 py-1 text-xs text-white/80 hover:text-white"
              >
                Show {Math.min(PAGE, bets.length - shown)} more of {bets.length - shown}
              </button>
            )}
          </div>
        )}
      </div>

      {board.replay && board.replay.length > 0 && (
        <div>
          <SubHead>Each combo over the last 7 days, if we had played it every window</SubHead>
          <p className="mt-2 max-w-3xl text-xs text-white/60">
            {board.replayWindows} past windows, every market&apos;s favourite 2 minutes before the
            close. The best-8 lists use today&apos;s ranking, so those two rows look a little better
            than they would have live.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Combo</Th>
                  <Th right>Windows</Th>
                  <Th right>All legs right</Th>
                  <Th right>Right %</Th>
                  <Th right>Price said</Th>
                  <Th right>Legs</Th>
                  <Th>Missed most</Th>
                </tr>
              </thead>
              <tbody>
                {board.replay.map((r) => {
                  const rate = r.windows ? r.allRight / r.windows : null;
                  return (
                    <tr key={r.rule} className="border-t border-white/5">
                      <Td>{ruleLabel(r.rule)}</Td>
                      <Td right>{r.windows}</Td>
                      <Td right>{r.allRight}</Td>
                      <Td
                        right
                        className={tone(
                          rate != null && r.avgChance != null ? rate - r.avgChance : null,
                        )}
                      >
                        {pct(rate, 1)}
                      </Td>
                      <Td right>{pct(r.avgChance, 1)}</Td>
                      <Td right>{r.avgLegs == null ? '—' : r.avgLegs.toFixed(1)}</Td>
                      <Td>{r.worst ? `${r.worst.name} (${r.worst.misses})` : '—'}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {board.oil && board.oil.length > 0 && (
        <div>
          <SubHead>Oil on paper: does it move with the others?</SubHead>
          <p className="mt-2 max-w-3xl text-xs text-white/60">
            How often oil finished the same way (both UP or both DOWN) as each market in the same
            window, last 7 days. Near 50% means unrelated; far from 50% either way is a link worth
            using.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Oil vs</Th>
                  <Th right>Windows</Th>
                  <Th right>Same way</Th>
                  <Th right>Same %</Th>
                </tr>
              </thead>
              <tbody>
                {board.oil.map((m) => (
                  <tr key={`${m.name}-${m.other}`} className="border-t border-white/5">
                    <Td>{m.other}</Td>
                    <Td right>{m.windows}</Td>
                    <Td right>{m.same}</Td>
                    <Td right>{pct(m.same / m.windows, 1)}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div>
        <SubHead>Easiest markets to call, last 7 days</SubHead>
        <p className="mt-2 max-w-3xl text-xs text-white/60">
          Each market&apos;s favourite 2 minutes before the close, once per window, best first. The
          best-8 combos take the top of this list, so the hardest market to call is left out. A
          market right more often than its price says is one we call better than Kalshi.
        </p>
        {board.markets.length === 0 ? (
          <p className="mt-3 text-sm text-white/60">No settled legs yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Market</Th>
                  <Th>Type</Th>
                  <Th>In best 8</Th>
                  <Th right>Windows</Th>
                  <Th right>Right</Th>
                  <Th right>Right %</Th>
                  <Th right>Price said</Th>
                  <Th right>Better than price</Th>
                </tr>
              </thead>
              <tbody>
                {board.markets.map((m) => {
                  const rate = m.settled ? m.right / m.settled : null;
                  const gap = rate != null && m.avgChance != null ? rate - m.avgChance : null;
                  return (
                    <tr key={m.name} className="border-t border-white/5">
                      <Td>{m.name}</Td>
                      <Td>{m.commodity ? 'Commodity' : 'Crypto'}</Td>
                      <Td>
                        {[m.inBestCrypto ? 'crypto' : '', m.inBestMixed ? 'overall' : '']
                          .filter(Boolean)
                          .join(', ') || '—'}
                      </Td>
                      <Td right>{m.settled}</Td>
                      <Td right>{m.right}</Td>
                      <Td right>{pct(rate, 1)}</Td>
                      <Td right>{pct(m.avgChance, 1)}</Td>
                      <Td right className={tone(gap)}>
                        {gap == null ? '—' : (gap >= 0 ? '+' : '−') + pct(Math.abs(gap), 1)}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
