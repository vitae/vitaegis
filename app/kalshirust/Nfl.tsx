'use client';

// NFL picks: every open Kalshi NFL leg for games that haven't kicked off, its stats chance against Kalshi's price,
// and combos built from the legs that beat their price. Picks only; nothing here places a bet.

import { useEffect, useMemo, useState } from 'react';
import type { Combo, Leg, NflBoard } from '@/lib/kalshirust-nfl';
import NflTracker from './NflTracker';
import { hst, pct, Stat, SubHead, Td, Th } from './ui';

const POLL_MS = 5 * 60_000;
const PAGE = 40;

const c = (x: number) => `${Math.round(x * 100)}¢`;
const signedC = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 100))}¢`;
const edgeTone = (x: number) =>
  x >= 0.03 ? 'text-vitae-green' : x <= -0.03 ? 'text-vitae-red' : 'text-white/70';

function LegChip({ leg }: { leg: Leg }) {
  return (
    <span
      title={`${leg.game} · Kalshi ${c(leg.ask)} · stats ${pct(leg.p)} · ${leg.basis}${leg.injury ? ` · injury report: ${leg.injury}` : ''}`}
      className="inline-flex items-center gap-1 rounded border border-white/20 px-1.5 py-0.5 text-[11px] text-white/85"
    >
      {leg.label}
      <span className="text-white/50">
        {pct(leg.p)} vs {c(leg.ask)}
      </span>
      {leg.injury && <span className="text-vitae-red">{leg.injury}</span>}
    </span>
  );
}

function Ladder({ ladder }: { ladder: Combo[] }) {
  if (!ladder.length)
    return (
      <p className="mt-3 text-sm text-white/60">
        No combo yet: fewer than two legs are 60%+ likely and beat their Kalshi price by 3¢ or more.
        More legs open as Kalshi lists the weekend&apos;s player markets.
      </p>
    );
  const most = [...ladder].reverse().find((x) => x.chance >= 0.5);
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-white/60">
          <tr>
            <Th right>Legs</Th>
            <Th right>Chance all land</Th>
            <Th right>Price (legs bought one by one)</Th>
            <Th right>Pays per $1 if it lands</Th>
            <Th right>Expected per $1</Th>
            <Th>The legs</Th>
          </tr>
        </thead>
        <tbody>
          {ladder.map((x) => (
            <tr
              key={x.legs.length}
              className={`border-t border-white/5 align-top ${x === most ? 'bg-vitae-green/5' : ''}`}
            >
              <Td right className={x === most ? 'font-semibold text-vitae-green' : ''}>
                {x.legs.length}
                {x === most && (
                  <span className="block text-[10px] uppercase tracking-[0.12em]">
                    most legs at 50%+
                  </span>
                )}
              </Td>
              <Td right>{pct(x.chance)}</Td>
              <Td right>{c(x.price)}</Td>
              <Td right>${(1 / x.price).toFixed(2)}</Td>
              <Td right className={x.value >= 0 ? 'text-vitae-green' : 'text-vitae-red'}>
                {x.value >= 0 ? '+' : '−'}${Math.abs(x.value).toFixed(2)}
              </Td>
              <Td className="whitespace-normal">
                <div className="flex min-w-[18rem] flex-wrap gap-1">
                  {x.legs.map((l) => (
                    <LegChip key={l.ticker} leg={l} />
                  ))}
                </div>
              </Td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Nfl() {
  const [board, setBoard] = useState<NflBoard | null>(null);
  const [error, setError] = useState('');
  const [game, setGame] = useState('all');
  const [valueOnly, setValueOnly] = useState(false);
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/nfl');
        const body = (await res.json()) as NflBoard & { error?: string };
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        if (alive) {
          setBoard(body);
          setError('');
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Could not load the NFL picks.');
      }
    };
    void load();
    const poll = window.setInterval(() => void load(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(poll);
    };
  }, []);

  const legs = useMemo(
    () =>
      (board?.legs ?? []).filter(
        (l) => (game === 'all' || l.gameId === game) && (!valueOnly || l.edge >= 0.03),
      ),
    [board, game, valueOnly],
  );

  if (!board) return <p className="text-sm text-white/60">{error || 'Loading…'}</p>;
  const ladder = game === 'all' ? board.ladder : (board.byGame[game] ?? []);
  const most = [...board.ladder].reverse().find((x) => x.chance >= 0.5);

  return (
    <div className="space-y-8">
      {error && <p className="text-sm text-vitae-red">{error}</p>}

      <div className="rounded-md border border-white/15 px-3 py-2 text-sm text-white/70">
        Picks only: nothing here places a bet. Week {board.week ?? '—'}, player stats through week{' '}
        {board.dataThrough ?? '—'}. Updated {hst(board.asOf)}.
      </div>

      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        <Stat
          label="Games with Kalshi legs"
          value={String(board.games.length)}
          sub="not kicked off yet"
        />
        <Stat
          label="Legs rated"
          value={String(board.rated)}
          sub="one per player stat or game line"
        />
        <Stat
          label="Legs beating the price"
          value={String(board.value)}
          toneClass={board.value ? 'text-vitae-green' : 'text-white'}
          sub="stats chance 3¢+ above Kalshi's ask"
        />
        <Stat
          label="Most legs at 50%+"
          value={most ? String(most.legs.length) : '—'}
          toneClass={most ? 'text-vitae-green' : 'text-white/60'}
          sub={
            most ? `${pct(most.chance)} to land, costs ${c(most.price)}` : 'no combo qualifies yet'
          }
        />
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Game">
        {[{ id: 'all', label: 'All games', kickoff: '' }, ...board.games].map((g) => (
          <button
            key={g.id}
            type="button"
            role="tab"
            aria-selected={game === g.id}
            onClick={() => {
              setGame(g.id);
              setShown(PAGE);
            }}
            className={`rounded-md border px-2.5 py-1 text-[11px] uppercase tracking-[0.14em] ${
              game === g.id
                ? 'border-vitae-cyan/70 text-vitae-cyan'
                : 'border-white/15 text-white/60 hover:text-white'
            }`}
          >
            {g.label}
            {g.kickoff && (
              <span className="ml-1 normal-case tracking-normal text-white/40">
                {hst(g.kickoff)}
              </span>
            )}
          </button>
        ))}
      </div>

      <div>
        <SubHead>Combos: the surest legs that beat their price, one more leg per row</SubHead>
        <Ladder ladder={ladder} />
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SubHead>Every leg: stats chance against Kalshi&apos;s price, best value first</SubHead>
          <label className="flex items-center gap-2 text-xs text-white/60">
            <input
              type="checkbox"
              checked={valueOnly}
              onChange={(e) => setValueOnly(e.target.checked)}
            />
            Only legs beating the price
          </label>
        </div>
        {legs.length === 0 ? (
          <p className="mt-3 text-sm text-white/60">No legs to show.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Kickoff (HST)</Th>
                  <Th>Game</Th>
                  <Th>Leg</Th>
                  <Th right>Kalshi price</Th>
                  <Th right>Stats chance</Th>
                  <Th right>Edge</Th>
                  <Th>Based on</Th>
                  <Th>Injury report</Th>
                </tr>
              </thead>
              <tbody>
                {legs.slice(0, shown).map((l) => (
                  <tr key={l.ticker} className="border-t border-white/5">
                    <Td>{hst(l.kickoff)}</Td>
                    <Td>{l.game}</Td>
                    <Td>{l.label}</Td>
                    <Td right>{c(l.ask)}</Td>
                    <Td right>{pct(l.p)}</Td>
                    <Td right className={edgeTone(l.edge)}>
                      {signedC(l.edge)}
                    </Td>
                    <Td className="text-white/60">{l.basis}</Td>
                    <Td className={l.injury ? 'text-vitae-red' : 'text-white/40'}>
                      {l.injury ?? '—'}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
            {legs.length > shown && (
              <button
                type="button"
                onClick={() => setShown((s) => s + PAGE)}
                className="mt-3 rounded-md border border-white/15 px-3 py-1 text-xs text-white/70 hover:text-white"
              >
                Show more ({legs.length - shown} left)
              </button>
            )}
          </div>
        )}
      </div>

      <div>
        <SubHead>Tracker: big trades as they happen, and how every pick did</SubHead>
        <div className="mt-3">
          <NflTracker />
        </div>
      </div>

      <p className="max-w-3xl text-xs leading-relaxed text-white/50">
        How the chance is worked out: player legs use this season&apos;s game logs from nflverse,
        recent games weighted more, then corrected by a test on every game this season (25,532
        player legs, weeks 1-14). In that test legs rated 80-90% landed 84% of the time, but legs
        rated 90%+ landed only 85% (injuries, blowouts, game plans), so no player leg is rated above
        90%. Game results, spreads and totals use the sportsbook line nflverse records. A
        combo&apos;s chance multiplies its legs, which ignores that legs in the same game move
        together, and Kalshi&apos;s real combo quote comes from a market maker and is usually worse
        than the legs bought one by one. Check the injury report before kickoff: statuses show here
        once teams file them for the week.
      </p>
    </div>
  );
}
