'use client';

// /kalshirust: the bot's HUD. Leads with the paper balance, win rate and profit, then the window
// now as the gap rule sees it, the chart model against the market, and every trade. Polls
// /api/kalshirust every second and takes the bot's real-time heartbeat push in between.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Calm from './Calm';
import WinGauge from './WinGauge';
import { riskRecord } from '@/lib/kalshirust-risk';
import { useRiskBets } from './useRisk';
import type { GaugeNow } from '@/lib/kalshirust-gauge';
import OtherPaper from './OtherPaper';
import Combos from './Combos';
import Nfl from './Nfl';
import {
  dollars,
  PAPER_BANKROLL_CENTS,
  PAPER_START,
  signedDollars,
  WINDOW_SECS,
  withLiveQuote,
  type ExchangeCheck,
  type KalshirustEvent,
  type PaperAccount,
  type Summary,
  type Trade,
} from '@/lib/kalshirust';
import {
  CALL_MINUTES,
  chartCall,
  marketCall,
  outcome,
  type PredictionWindow,
} from '@/lib/kalshirust-predictions';
import {
  balanceCurve,
  GAP,
  gapRead,
  headToHead,
  record,
  ruleBoard,
  ruleOf,
  winProfitCents,
  within,
  type GapRead,
  type HeadToHead,
  type TradeRecord,
} from '@/lib/kalshirust-scoreboard';
import { ledgerRows, type LedgerRow } from '@/lib/kalshirust-patterns';
import type { ChopLabel } from '@/lib/kalshirust-chop';
import kalshiStyles from '../kalshi/kalshi.module.css';
import {
  ClassicSections,
  Controls,
  EMPTY_CONFIG,
  HostPill,
  Pill,
  WindowsSection,
  type Config,
  type Payload,
} from './Board';
import LiveChart from './LiveChart';
import VolumePanel from './VolumePanel';
import { isVps, useVpsTrades } from './useVpsTrades';
import { isRisk, useRiskTrades } from './useRiskTrades';
import { liveQuote, useLiveChannel, useLiveJoined } from './liveQuote';
import {
  clock,
  hst,
  mmss,
  Paper,
  pct,
  Section,
  SubHead,
  Td,
  Th,
  TickerLink,
  tone,
  usd,
} from './ui';

/** The bot pushes its quotes and a refresh on every trade, so the summary is only polled as a fallback. */
const POLL_MS = 15_000;
const POLL_DISCONNECTED_MS = 5_000;
const RESULT_AFTER_CLOSE_MS = 10_000;
const REFRESH_EVENT = 'kalshirust-refresh';
const CALLS_MS = 30_000;
const DAY_MS = 86_400_000;
const TRADE_ROWS = 30;
const CYAN = 'text-vitae-cyan';
const ACCENT_VALUE = {
  green: 'text-vitae-green [text-shadow:0_0_18px_rgba(0,255,0,0.45)]',
  cyan: 'text-vitae-cyan [text-shadow:0_0_18px_rgba(0,255,255,0.5)]',
  orange: 'text-vitae-orange [text-shadow:0_0_18px_rgba(255,128,0,0.5)]',
};
const ACCENT_BOX = {
  green: 'border border-vitae-green/40 shadow-[0_0_40px_rgba(0,255,0,0.12)]',
  cyan: 'border border-vitae-cyan/30 shadow-[0_0_40px_rgba(0,255,255,0.12)]',
  orange: 'border border-vitae-orange/40 shadow-[0_0_40px_rgba(255,128,0,0.12)]',
};
const ACCENT_LABEL = {
  green: 'text-vitae-green/90',
  cyan: 'text-vitae-cyan/80',
  orange: 'text-vitae-orange/90',
};

const NAV = [
  { id: 'score', title: 'Score' },
  { id: 'now', title: 'Now' },
  { id: 'windows', title: 'Windows' },
  { id: 'model', title: 'Chart vs market' },
  { id: 'trades', title: 'Trades' },
  { id: 'rules', title: 'Rules' },
  { id: 'calls', title: 'Up or down calls' },
  { id: 'patterns', title: 'Pattern lab' },
  { id: 'comeback', title: 'Comeback' },
  { id: 'detail', title: 'Trade detail' },
  { id: 'system', title: 'Bot and exchange' },
  { id: 'research', title: 'Research' },
  { id: 'hermes', title: 'Hermes' },
  { id: 'trends', title: 'Bitcoin Trends' },
  { id: 'gold', title: 'Gold' },
  { id: 'studies', title: 'Studies' },
  { id: 'otherbtc', title: 'Other Bitcoin markets' },
  { id: 'combos', title: 'Combos' },
  { id: 'nfl', title: 'NFL picks' },
];

const upDown = (side: 'yes' | 'no' | null) =>
  side === 'yes' ? 'UP' : side === 'no' ? 'DOWN' : '—';

export default function Hud() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const appTrades = useAppTrades();
  const joined = useLiveJoined();
  const refreshTimer = useRef<number | undefined>(undefined);

  const load = useCallback(async (fresh = false) => {
    try {
      const res = await fetch(fresh ? `/api/kalshirust?fresh=${Date.now()}` : '/api/kalshirust', {
        cache: 'no-store',
      });
      const body = (await res.json()) as Payload & { error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setData(withLiveQuote(body, liveQuote()?.quote ?? null));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the bot log.');
    }
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    const beat = () => {
      setNow(Date.now());
      const quote = liveQuote()?.quote ?? null;
      setData((d) => (d ? withLiveQuote(d, quote) : d));
      timer = window.setTimeout(beat, 1000 - (Date.now() % 1000) + 5);
    };
    beat();
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  useEffect(() => {
    void load();
    const poll = window.setInterval(
      () => document.visibilityState === 'visible' && void load(),
      joined ? POLL_MS : POLL_DISCONNECTED_MS,
    );
    return () => window.clearInterval(poll);
  }, [load, joined]);

  // The bot logs a window's result a few seconds after its close, without a refresh push.
  const closed = Math.floor((now - RESULT_AFTER_CLOSE_MS) / (WINDOW_SECS * 1000));
  const closedSeen = useRef(closed);
  useEffect(() => {
    if (closedSeen.current === closed) return;
    closedSeen.current = closed;
    void load(true);
  }, [closed, load]);

  const onRefresh = useCallback(() => {
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      void load(true);
      window.dispatchEvent(new Event(REFRESH_EVENT));
    }, 120);
  }, [load]);
  useLiveChannel(onRefresh);

  const onChanged = useCallback(
    async (patch: Partial<Config>) => {
      setData((d) => (d ? { ...d, config: { ...d.config, ...patch } } : d));
      await load(true);
    },
    [load],
  );

  const config = data?.config ?? EMPTY_CONFIG;
  const status = data?.online ? data.status : null;
  const paper = data?.paper;
  const paperTrades = useMemo(() => paper?.trades ?? [], [paper]);
  const trades = data?.trades;
  const realTrades = useMemo(() => (trades ?? []).filter((t) => t.live), [trades]);
  const liveTrades = useMemo(() => realTrades.filter((t) => t.source !== 'manual'), [realTrades]);
  const handTrades = useMemo(() => (trades ?? []).filter((t) => t.source === 'manual'), [trades]);
  const windowRows = data?.windows.rows;
  const ledger = useMemo(
    () => (windowRows ? ledgerRows(windowRows, [...liveTrades, ...paperTrades]) : []),
    [windowRows, liveTrades, paperTrades],
  );
  const calls = usePredictionWindows();
  const { trades: vpsTrades, live: vpsLive } = useVpsTrades();
  const yoursReal = useMemo(() => vpsTrades.filter((t) => t.live), [vpsTrades]);
  const riskTrades = useRiskTrades();

  return (
    <main
      className={`lens min-h-screen w-full bg-black text-left text-white ${kalshiStyles.numeric}`}
    >
      <div className="mx-auto max-w-7xl px-4 pb-28 pt-6 sm:px-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.25em] text-vitae-green">
              Vitaegis · Kalshi · Bitcoin 15 min
            </p>
            <h1 className="mt-1 text-3xl font-semibold leading-tight tracking-[0.08em] sm:text-4xl">
              KALSHIRUST
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <Pill
                on={!!status}
                pulse={!!status}
                label={status ? 'Bot Online' : 'Bot Offline'}
                detail={
                  data?.status
                    ? `${Math.max(0, Math.round((now - Date.parse(data.status.created_at)) / 1000))}s`
                    : undefined
                }
              />
              <HostPill config={data ? data.config : null} now={now} trades={liveTrades} />
              <Pill
                on={!!status}
                tone={status?.live ? 'green' : 'amber'}
                label={
                  status?.live ? (
                    'LIVE TRADING ON'
                  ) : (
                    <span className="text-vitae-cyan">Paper Only</span>
                  )
                }
                detail={
                  status?.live ? (
                    <>
                      <span className="text-vitae-green">live</span> +{' '}
                      <span className="text-vitae-cyan">paper</span>
                      {vpsLive && (
                        <>
                          {' '}
                          + <span className="text-vitae-orange">yours</span>
                        </>
                      )}
                    </>
                  ) : (
                    'no real orders'
                  )
                }
              />
              <Pill
                on
                label="Gap Rule"
                detail={`$${GAP.stakeDollars} when the chart beats the price by ${GAP.minEdge * 100}¢`}
              />
            </div>
          </div>
          <Controls config={config} onChanged={onChanged} />
        </header>

        {data && (
          <div className="mt-4">
            <StakeControl
              account="main"
              current={config.realFlatDollars ?? null}
              inForce={MAIN_STAKE_IN_FORCE}
              onChanged={() => onChanged({})}
            />
          </div>
        )}

        <nav
          aria-label="Sections"
          className="sticky top-0 z-20 -mx-4 mt-5 flex gap-1 overflow-x-auto border-y border-white/10 bg-black/85 px-4 py-2 text-[11px] uppercase tracking-[0.2em] backdrop-blur sm:-mx-6 sm:px-6"
        >
          {NAV.map((s, i) => (
            <a
              key={s.id}
              href={`#${s.id}`}
              className="whitespace-nowrap rounded-md px-3 py-1.5 text-white/60 hover:bg-white/5 hover:text-vitae-green"
            >
              <span className="mr-1.5 text-vitae-green">{String(i + 1).padStart(2, '0')}</span>
              {s.title}
            </a>
          ))}
        </nav>

        {data?.liveStop && (
          <p
            role="status"
            className="mt-6 rounded-xl border border-vitae-red/40 bg-vitae-red/10 px-4 py-3 text-sm text-white/85"
          >
            {data.liveStop}
          </p>
        )}
        {error && <p className="mt-6 text-sm text-vitae-red">{error}</p>}
        {!data && !error && <p className="mt-8 text-sm text-white/60">Loading…</p>}

        {data && (
          <>
            <Score
              paper={data.paper ?? null}
              paperTrades={paperTrades}
              liveTrades={liveTrades}
              status={status}
              since={config.shownSince ?? null}
              now={now}
            />

            <Section
              id="now"
              index="02"
              title="The window now"
              note="What the gap rule sees this second: the chart model's chance against Kalshi's price, and whether that clears the bar to bet."
            >
              <NowPanel status={status} trades={[...paperTrades, ...liveTrades]} now={now} />
              <HandTracker trades={appTrades} aside={<VolumePanel />} />
              <div className="mt-4">
                <LiveChart
                  status={status}
                  ledger={ledger}
                  trades={realTrades}
                  paperTrades={paperTrades}
                  vpsTrades={vpsTrades}
                  appBets={appTrades ?? []}
                  now={now}
                />
              </div>
            </Section>

            <WindowsSection data={data} now={now} config={config} index="03" yours={yoursReal} />

            <Section
              id="gauge"
              index="GAUGE"
              title="Win gauge"
              note="The sigma score is how far BTC is past the strike for the leading side, in sigmas of the move still to come. The chance is how often a leader that far ahead with that much time left went on to win over 1,306 windows (Dec 10 to 24); the multiplier is wins per loss at that chance, 10x at most. Volatility is BTC's last 5 minutes against its last hour: calm under 0.8, choppy from 1.25. The win-streak zone is 2 or more Forecast paper wins in a row in a calm market: in the replay, bets placed there won 70 of 77, against 27 of 37 with under two wins behind them. It describes the market only: no rule or stake reads it."
            >
              <WinGauge live={(status as { gauge?: GaugeNow } | null)?.gauge ?? null} />
            </Section>

            <Section
              id="calm"
              index="CALM"
              title="Calm or choppy"
              note="How often BTC crossed the strike per window over the last hour, against the normal level. A cross is BTC moving from more than $10 above the strike to more than $10 below, or back. It describes the market only: no rule or stake reads it."
            >
              <Calm />
            </Section>

            <Section
              id="model"
              index="04"
              title="Chart model vs market"
              note="Every minute from 14 to 5 minutes left in every window, the chart model's UP or DOWN call and the market favourite's, scored on how the window settled. The gap rule only pays if the chart model is right where the two disagree."
            >
              <ModelVsMarket windows={calls.windows} asOf={calls.asOf} problem={calls.problem} />
            </Section>

            <Section
              id="trades"
              index="05"
              title="Trades"
              note={
                <>
                  Every trade, newest first. <Paper>Paper trades are cyan</Paper>;{' '}
                  <span className="text-vitae-green">the bot&apos;s live trades are green</span>;{' '}
                  <span className="text-vitae-orange">
                    Your Account&apos;s real bets are orange
                  </span>
                  ; <span className="text-vitae-magenta">your own manual bets are magenta</span> and
                  stay out of the bot&apos;s totals.
                </>
              }
            >
              <TradeList
                trades={[...paperTrades, ...riskTrades, ...liveTrades, ...vpsTrades, ...handTrades]}
                ledger={ledger}
                status={status}
                now={now}
              />
              <HandTracker trades={appTrades} title="Your manual bets · placed in the Kalshi app" />
            </Section>

            <Section
              id="rules"
              index="06"
              title="Rules scoreboard"
              note="Each rule's record on each account, most profitable first."
            >
              <RuleTable trades={[...paperTrades, ...liveTrades]} />
            </Section>

            <ClassicSections data={data} now={now} config={config} />

            <Section
              id="otherbtc"
              index="17"
              title={<span className="text-vitae-orange">Other Bitcoin markets</span>}
              note={
                <>
                  <Paper>Paper only</Paper>, no real order: pretend $100 bets on Kalshi&apos;s
                  hourly, daily and yearly Bitcoin markets, bought at the ask with Kalshi&apos;s
                  taker fee taken off. They settle on CF Benchmarks&apos; Bitcoin index, not
                  Coinbase.
                </>
              }
            >
              <OtherPaper />
            </Section>

            <Section
              id="combos"
              index="18"
              title="Combos: $5 real money on BTC+ETH and every leg 90c+, no Gold"
              note="Kept apart from the BTC windows. Two minutes before every close the bot takes each 15-minute crypto and metals market's favourite and bets on paper on each combo. Real money ($5 each) on BTC+ETH and every leg 90c+, only in the last 2 minutes, every leg 80%+, never above the legs' price, and only when a maker quotes. The others were dropped. Earlier combos: BTC ETH SOL XRP DOGE, BTC SOL XRP, BTC ETH Gold Silver Platinum, the best 8 (no BTC, oil or copper), ETH SOL XRP DOGE, the 7 coins ETH SOL XRP DOGE BNB HYPE ZEC, 7 coins + 1, ETH + BTC, Gold + Silver, ETH + DOGE + BNB, BTC + Gold, BTC + ETH + Gold and every leg at 90¢+. Oil is tracked on its own. Green legs landed, red legs missed."
            >
              <Combos />
            </Section>

            <Section
              id="nfl"
              index="19"
              title="NFL picks: legs and combos for the next games"
              note="Every open Kalshi NFL leg for games that haven't kicked off, with a stats chance next to Kalshi's price: player legs from this season's game logs, game legs from the sportsbook line. Combos stack the surest legs that beat their price. Picks only, no bets placed."
            >
              <Nfl />
            </Section>
          </>
        )}

        <p className="mt-14 border-t border-white/10 pt-4 text-xs text-white/35">
          Bot heartbeat pushed live, page refreshed every second. Bitcoin from Coinbase. Times are
          Honolulu.
        </p>
      </div>
    </main>
  );
}

function usePredictionWindows() {
  const [windows, setWindows] = useState<PredictionWindow[] | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/predictions');
        const body = (await res.json()) as {
          windows: PredictionWindow[];
          asOf: string;
          error?: string;
        };
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        if (cancelled) return;
        setWindows(body.windows);
        setAsOf(body.asOf);
        setProblem('');
      } catch (e) {
        if (!cancelled) setProblem(e instanceof Error ? e.message : 'Could not load the calls.');
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), CALLS_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);
  return { windows, asOf, problem };
}

// ---------------------------------------------------------------------------
// 01 Score
// ---------------------------------------------------------------------------

function Score({
  paper,
  paperTrades,
  liveTrades,
  status,
  since,
  now,
}: {
  paper: PaperAccount | null;
  paperTrades: Trade[];
  liveTrades: Trade[];
  status: Summary['status'];
  since: string | null;
  now: number;
}) {
  const live = record(liveTrades);
  const paperAll = record(paperTrades);
  const paperValue = PAPER_BANKROLL_CENTS + paperAll.pnlCents;
  const paperCash = paper?.balanceCents ?? paperValue;
  const liveCurve = useMemo(() => balanceCurve(liveTrades, 0), [liveTrades]);
  const paperCurve = useMemo(() => balanceCurve(paperTrades, PAPER_BANKROLL_CENTS), [paperTrades]);
  const liveOpen = liveTrades
    .filter((t) => t.settledAt == null)
    .reduce((a, t) => a + (t.costCents ?? 0) + (t.feeCents ?? 0), 0);
  const liveExpect = expectedOpen(liveTrades);
  const paperExpect = expectedOpen(paperTrades);
  const riskBets = useRiskBets();
  const riskExtra = (riskBets ?? []).reduce((a, b) => a + b.pnlCents, 0);
  const riskPnl = paperAll.pnlCents + riskExtra;
  const riskWins = (riskBets ?? []).filter((b) => b.won).length;

  return (
    <section id="score" aria-label="Score" className="mt-6 scroll-mt-20 space-y-3">
      <h2 className="text-sm font-semibold uppercase tracking-[0.2em] text-white">Hermes VPS</h2>
      <AccountRow
        name="Live"
        accent="green"
        trades={liveTrades}
        now={now}
        hero={
          <div className="glass-panel relative overflow-hidden rounded-2xl border border-vitae-green/40 p-5 shadow-[0_0_40px_rgba(0,255,0,0.12)]">
            <p className="text-[11px] uppercase tracking-[0.2em] text-vitae-green/90">
              Live account · real money since {hst(since)}
            </p>
            <p className="mt-2 text-4xl font-semibold text-vitae-green [text-shadow:0_0_18px_rgba(0,255,0,0.55)] sm:text-5xl">
              {signedDollars(live.pnlCents)}
            </p>
            <p className="mt-1 text-sm text-white/60">
              Bot profit after fees
              {liveOpen > 0 ? ` · ${dollars(liveOpen)} riding on ${live.open} open` : ''}
              {liveOpen > 0 && liveExpect != null ? (
                <span className="text-vitae-green">
                  {' '}
                  · expected earnings {signedDollars(liveExpect)} if all win
                </span>
              ) : null}
            </p>
            <Sparkline points={liveCurve} start={0} color="#00ff00" />
          </div>
        }
      />
      <AccountRow
        name="Paper"
        accent="cyan"
        trades={paperTrades}
        now={now}
        extra={(r) => (
          <span key="gap">
            Gap Rule{' '}
            {r.gap.settled
              ? `${pct(r.gap.winRate)} · ${r.gap.wins}–${r.gap.losses}`
              : 'no trades yet'}
          </span>
        )}
        hero={
          <div className="glass-panel relative overflow-hidden rounded-2xl p-5 shadow-[0_0_40px_rgba(0,255,255,0.12)]">
            <p className="text-[11px] uppercase tracking-[0.2em] text-vitae-cyan/80">
              Paper account · {dollars(PAPER_BANKROLL_CENTS)} from{' '}
              {hst(since && since > PAPER_START ? since : PAPER_START)}
            </p>
            <p
              className={`mt-2 text-4xl font-semibold sm:text-5xl ${CYAN} [text-shadow:0_0_18px_rgba(0,255,255,0.55)]`}
            >
              {usd(paperValue / 100)}
            </p>
            <p className="mt-1 text-sm">
              <span className={tone(paperAll.pnlCents)}>{signedDollars(paperAll.pnlCents)}</span>
              <span className="text-white/60">
                {' '}
                ({paperAll.pnlCents >= 0 ? '+' : '−'}
                {((Math.abs(paperAll.pnlCents) / PAPER_BANKROLL_CENTS) * 100).toFixed(1)}%) since
                start
                {paperAll.open > 0
                  ? ` · ${dollars(paperCash)} cash, ${dollars(paperValue - paperCash)} riding on ${paperAll.open} open`
                  : ''}
              </span>
              {paperAll.open > 0 && paperExpect != null ? (
                <span className="text-vitae-cyan">
                  {' '}
                  · expected earnings {signedDollars(paperExpect)} if all win
                </span>
              ) : null}
            </p>
            <Sparkline points={paperCurve} start={PAPER_BANKROLL_CENTS} />
          </div>
        }
      />
      <div className="glass-panel relative overflow-hidden rounded-2xl border border-vitae-yellow/40 p-5 shadow-[0_0_40px_rgba(255,255,0,0.10)]">
        <p className="text-[11px] uppercase tracking-[0.2em] text-vitae-yellow/90">
          Risk account · paper as if RISK mode were on · {dollars(PAPER_BANKROLL_CENTS)} from{' '}
          {hst(since && since > PAPER_START ? since : PAPER_START)}
        </p>
        <p className="mt-2 text-4xl font-semibold text-vitae-yellow [text-shadow:0_0_18px_rgba(255,255,0,0.45)] sm:text-5xl">
          {usd((PAPER_BANKROLL_CENTS + riskPnl) / 100)}
        </p>
        <p className="mt-1 text-sm text-vitae-yellow">
          {signedDollars(riskPnl)} ({riskPnl >= 0 ? '+' : '−'}
          {((Math.abs(riskPnl) / PAPER_BANKROLL_CENTS) * 100).toFixed(1)}%) since start
          <span className="text-white/60">
            {' '}
            · the paper account {signedDollars(paperAll.pnlCents)}, plus{' '}
            {riskBets == null
              ? 'extra bets loading'
              : riskBets.length === 0
                ? 'no extra bets yet'
                : `${riskBets.length} extra bet${riskBets.length === 1 ? '' : 's'} (${riskWins} won) ${signedDollars(riskExtra)}`}
          </span>
        </p>
        {riskBets ? (
          <ul className="mt-3 flex flex-wrap gap-2 text-xs">
            {riskRecord(riskBets).map((r) => (
              <li
                key={r.name}
                className="rounded border border-vitae-yellow/30 px-2 py-1 text-white/80"
              >
                <span className="text-vitae-yellow">{r.name}</span>{' '}
                {r.wins + r.losses
                  ? `${Math.round((r.wins / (r.wins + r.losses)) * 100)}% · ${r.wins}–${r.losses} · ${signedDollars(r.pnlCents)}`
                  : 'no bets yet'}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="mt-2 text-xs text-white/60">
          Paper, not money, at $100 a bet. Analog bets only here. The extra Forecast bets are a
          projection: RISK lets it buy with BTC 0.9 sigmas ahead instead of 1.0, so each is a window
          where the leader peaked between 0.9 and 1.0 while Forecast could buy, at the book price
          that second.
        </p>
      </div>
      <KalshiVps now={now} />
    </section>
  );
}

interface KalshiVpsPayload {
  config: Config;
  realFlatDollars?: number | null;
  trades: Trade[];
  liveStop: string | null;
}

/** The second bot host, on its own Kalshi key and its own records: never mixed into the Hermes totals. */
function KalshiVps({ now }: { now: number }) {
  const [data, setData] = useState<KalshiVpsPayload | null>(null);
  const [problem, setProblem] = useState('');
  const load = useCallback(async (fresh = false) => {
    try {
      const res = await fetch(`/api/kalshirust/kalshi-vps${fresh ? `?fresh=${Date.now()}` : ''}`, {
        cache: 'no-store',
      });
      const body = (await res.json()) as KalshiVpsPayload & { error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setData(body);
      setProblem('');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Could not load the Kalshi VPS records.');
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(
      () => document.visibilityState === 'visible' && void load(),
      POLL_MS,
    );
    return () => window.clearInterval(timer);
  }, [load]);
  const onChanged = useCallback(
    async (patch: Partial<Config>) => {
      setData((d) => (d ? { ...d, config: { ...d.config, ...patch } } : d));
      await load(true);
    },
    [load],
  );

  const trades = useMemo(() => data?.trades ?? [], [data]);
  const all = record(trades);
  const curve = useMemo(() => balanceCurve(trades, 0), [trades]);
  return (
    <div id="kalshi-vps" className="scroll-mt-20 space-y-3 pt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-[0.2em] text-vitae-orange">
            Your Account · Kalshi VPS
          </h2>
          <HostPill config={data?.config ?? null} now={now} trades={trades} />
        </div>
        {data && <Controls host="kalshi" config={data.config} onChanged={onChanged} />}
      </div>
      {data && (
        <StakeControl
          account="vps"
          current={data.realFlatDollars ?? null}
          inForce
          onChanged={() => load(true)}
        />
      )}
      <AccountRow
        name="Your Account"
        accent="orange"
        trades={trades}
        now={now}
        hero={
          <div className="glass-panel relative overflow-hidden rounded-2xl border border-vitae-orange/40 p-5 shadow-[0_0_40px_rgba(255,128,0,0.12)]">
            <p className="text-[11px] uppercase tracking-[0.2em] text-vitae-orange/90">
              Your Account · real money
            </p>
            <p className="mt-2 text-4xl font-semibold text-vitae-orange [text-shadow:0_0_18px_rgba(255,128,0,0.55)] sm:text-5xl">
              {signedDollars(all.pnlCents)}
            </p>
            <p className="mt-1 text-sm text-white/60">
              {trades.length ? 'Bot profit after fees' : 'No trades recorded yet'}
            </p>
            {data?.liveStop && <p className="mt-1 text-sm text-vitae-red">{data.liveStop}</p>}
            {problem && <p className="mt-1 text-sm text-vitae-red">{problem}</p>}
            <Sparkline points={curve} start={0} color="#ff8000" />
          </div>
        }
      />
    </div>
  );
}

const STAKE_PRESETS = {
  vps: [1, 5, 10, 20, 50, 100, 500, 1000],
  main: [1, 10, 20, 50, 100, 500, 1000],
};

const MAIN_STAKE_IN_FORCE = true;

const STAKE_TONES = {
  vps: {
    label: 'Your Account bet size',
    fallback: 'default (30% of exchange 2)',
    box: 'border-vitae-orange/30 bg-vitae-orange/[0.05]',
    text: 'text-vitae-orange',
    focus: 'focus:border-vitae-orange',
    on: 'border-vitae-orange bg-vitae-orange text-black',
    off: 'border-vitae-orange/50 text-vitae-orange hover:bg-vitae-orange/10',
  },
  main: {
    label: 'Live account bet size',
    fallback: 'default (30% of exchange 2)',
    box: 'border-vitae-green/30 bg-vitae-green/[0.05]',
    text: 'text-vitae-green',
    focus: 'focus:border-vitae-green',
    on: 'border-vitae-green bg-vitae-green text-black',
    off: 'border-vitae-green/50 text-vitae-green hover:bg-vitae-green/10',
  },
} as const;

/** Sets a bot's flat real bet size with one tap, behind its own password; a bot that reads it picks it up within a couple of seconds. */
function StakeControl({
  account,
  current,
  inForce,
  onChanged,
}: {
  account: 'vps' | 'main';
  current: number | null;
  inForce: boolean;
  onChanged: () => void;
}) {
  const tone = STAKE_TONES[account];
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const send = async (value: number | null) => {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch('/api/kalshirust/stake', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account, password, dollars: value }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setNote({
        ok: true,
        text: value == null ? 'Back to the default size.' : `Bet size set to $${value}.`,
      });
      onChanged();
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : 'Request failed.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`space-y-2 rounded-xl border p-3 text-sm ${tone.box}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={tone.text}>
          {tone.label} {current != null ? `$${current}` : tone.fallback}
        </span>
        <input
          type="password"
          autoComplete="off"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="password"
          aria-label={`${tone.label} password`}
          className={`w-32 rounded-lg border border-white/20 bg-black px-3 py-1.5 text-white outline-none ${tone.focus}`}
        />
        {note && (
          <span className={note.ok ? 'text-vitae-green' : 'text-vitae-red'}>{note.text}</span>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {STAKE_PRESETS[account].map((d) => (
          <button
            key={d}
            type="button"
            disabled={busy || !password}
            aria-pressed={current === d}
            onClick={() => void send(d)}
            className={`rounded-lg border px-3 py-1.5 font-semibold disabled:opacity-40 ${current === d ? tone.on : tone.off}`}
          >
            ${d}
          </button>
        ))}
        <button
          type="button"
          disabled={busy || !password}
          aria-pressed={current == null}
          onClick={() => void send(null)}
          className={`rounded-lg border px-3 py-1.5 font-semibold disabled:opacity-40 ${
            current == null
              ? 'border-white bg-white text-black'
              : 'border-white/30 text-white/80 hover:bg-white/10'
          }`}
        >
          Default
        </button>
      </div>
      <p className="text-xs text-white/60">
        Each real bet is this many dollars, capped at 94% of the cash on exchange 2. The bot checks
        for a new size every 2 seconds with one tiny database read; it reads the Kalshi cash only
        once per 15-minute window.
        {inForce
          ? ''
          : ' Not in force yet: the size is saved, but the bot only follows it after its next restart.'}
      </p>
    </div>
  );
}

function expectedOpen(trades: Trade[]): number | null {
  const open = trades.filter((t) => t.settledAt == null && t.side && t.count);
  if (open.length === 0) return null;
  return open.reduce((sum, t) => sum + (winProfitCents(t) ?? 0), 0);
}

interface AppTrade {
  order_id: string;
  placed_at: string;
  ticker: string;
  side: 'yes' | 'no';
  count: number | string;
  price_cents: number | string;
  fee_cents: number | string;
  settles_at: string | null;
  result: 'open' | 'won' | 'lost';
  pnl_cents: number | null;
}

const APP_MS = 10_000;

/** The owner's own Kalshi app bets, outside the bot, one by one in magenta. No totals. */
function useAppTrades() {
  const [trades, setTrades] = useState<AppTrade[] | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async (fresh = false) => {
      try {
        const res = await fetch(
          fresh ? `/api/kalshirust/app-trades?fresh=${Date.now()}` : '/api/kalshirust/app-trades',
        );
        const body = (await res.json()) as { trades?: AppTrade[] };
        if (alive && res.ok && body.trades) setTrades(body.trades);
      } catch {
        /* keep the last list */
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), APP_MS);
    const onPush = () => void load(true);
    window.addEventListener(REFRESH_EVENT, onPush);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener(REFRESH_EVENT, onPush);
    };
  }, []);
  return trades;
}

function HandTracker({
  trades,
  title = 'Your Kalshi app bets · outside the bot',
  aside,
}: {
  trades: AppTrade[] | null;
  title?: string;
  aside?: ReactNode;
}) {
  const open = (trades ?? []).filter((t) => t.result === 'open');
  const recent = (trades ?? []).filter((t) => t.result !== 'open').slice(0, 6);
  return (
    <div className="mt-4 flex flex-wrap items-start gap-4 rounded-2xl border border-vitae-magenta/40 bg-vitae-magenta/[0.06] p-4 shadow-[0_0_30px_rgba(255,0,255,0.10)]">
      <div className="min-w-0 flex-1 basis-72">
        <p className="text-[11px] uppercase tracking-[0.2em] text-vitae-magenta/90">{title}</p>
        {trades == null || trades.length === 0 ? (
          <p className="mt-2 text-sm text-white/60">
            No app bets recorded yet. Each one shows here, one by one, once the bot starts reporting
            them.
          </p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {[...open, ...recent].map((t) => {
              const count = Number(t.count);
              const price = Number(t.price_cents);
              const stake = Math.round(count * price + Number(t.fee_cents));
              return (
                <li
                  key={t.order_id}
                  className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-vitae-magenta"
                >
                  <span className="text-vitae-magenta/70">{hst(t.placed_at, true)}</span>
                  <span className="font-semibold">
                    {t.side === 'yes' ? '▲ UP' : '▼ DOWN'} {count}× at {Math.round(price * 10) / 10}
                    ¢
                  </span>
                  <span className="text-vitae-magenta/80">{dollars(stake)} bet</span>
                  <span className="text-vitae-magenta/80">
                    wins {signedDollars(Math.round(count * 100 - stake))}
                  </span>
                  {t.result === 'open' ? (
                    <span className="text-vitae-magenta/70">open</span>
                  ) : (
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${t.result === 'won' ? 'bg-vitae-green/15 text-vitae-green' : 'bg-vitae-red/15 text-vitae-red'}`}
                    >
                      {t.result === 'won' ? 'WON' : 'LOST'}
                      {t.pnl_cents == null ? '' : ` ${signedDollars(t.pnl_cents)}`}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {aside && (
        <div className="ml-auto w-full min-w-0 flex-1 basis-96 sm:max-w-[34rem]">{aside}</div>
      )}
    </div>
  );
}

function AccountRow({
  name,
  trades,
  now,
  hero,
  extra,
  accent,
}: {
  name: 'Live' | 'Paper' | 'Your Account';
  accent?: 'green' | 'cyan' | 'orange';
  trades: Trade[];
  now: number;
  hero: React.ReactNode;
  extra?: (r: { gap: TradeRecord }) => React.ReactNode;
}) {
  const all = record(trades);
  const day = record(within(trades, DAY_MS, now));
  const gap = record(trades.filter((t) => ruleOf(t) === 'gap'));
  const label = name.toLowerCase();
  return (
    <div className="grid gap-3 lg:grid-cols-[1.4fr_1fr_1fr]">
      {hero}
      <BigStat
        accent={accent}
        label={`Win rate · ${label}`}
        value={pct(all.winRate)}
        valueClass={
          accent
            ? ACCENT_VALUE[accent]
            : all.winRate == null
              ? 'text-white/60'
              : all.winRate >= 0.7
                ? 'text-vitae-green'
                : all.winRate >= 0.5
                  ? 'text-white'
                  : 'text-vitae-red'
        }
        lines={[
          <WinLoss key="wl" r={all} />,
          ...(extra ? [extra({ gap })] : []),
          <span key="day">
            Last 24 h {day.settled ? `${pct(day.winRate)} · ${day.wins}–${day.losses}` : '—'}
          </span>,
        ]}
      />
      <BigStat
        accent={accent}
        label={`Profit · ${label}, after fees`}
        value={signedDollars(all.pnlCents)}
        valueClass={accent ? ACCENT_VALUE[accent] : tone(all.settled ? all.pnlCents : null)}
        lines={[
          <span key="day">
            Last 24 h <span className={tone(day.pnlCents)}>{signedDollars(day.pnlCents)}</span>
          </span>,
          <span key="avg">
            Avg win <span className="text-vitae-green">{signedDollars(all.avgWinCents)}</span> · avg
            loss <span className="text-vitae-red">{signedDollars(all.avgLossCents)}</span>
          </span>,
          <span key="open">
            {all.open} open · {all.trades} trades
          </span>,
        ]}
      />
    </div>
  );
}

function WinLoss({ r }: { r: TradeRecord }) {
  return (
    <span>
      <span className="text-vitae-green">{r.wins} won</span>
      <span className="text-white/40"> · </span>
      <span className="text-vitae-red">{r.losses} lost</span>
    </span>
  );
}

function BigStat({
  label,
  value,
  valueClass,
  lines,
  accent,
}: {
  accent?: 'green' | 'cyan' | 'orange';
  label: string;
  value: string;
  valueClass: string;
  lines: React.ReactNode[];
}) {
  return (
    <div className={`glass-panel rounded-2xl p-5 ${accent ? ACCENT_BOX[accent] : ''}`}>
      <p
        className={`text-[11px] uppercase tracking-[0.2em] ${accent ? ACCENT_LABEL[accent] : 'text-white/60'}`}
      >
        {label}
      </p>
      <p className={`mt-2 text-4xl font-semibold sm:text-5xl ${valueClass}`}>{value}</p>
      <div className="mt-2 space-y-0.5 text-sm text-white/70">
        {lines.map((l, i) => (
          <p key={i}>{l}</p>
        ))}
      </div>
    </div>
  );
}

function Sparkline({
  points,
  start,
  color = '#00ffff',
}: {
  points: { t: number; cents: number }[];
  start: number;
  color?: string;
}) {
  const W = 400;
  const H = 56;
  if (points.length < 2) {
    return (
      <p className="mt-4 text-xs text-white/40">
        The line starts once the account has two settled trades.
      </p>
    );
  }
  const values = [start, ...points.map((p) => p.cents)];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const y = (c: number) => H - 4 - ((c - lo) / Math.max(1, hi - lo)) * (H - 8);
  const x = (i: number) => (i / (values.length - 1)) * W;
  const d = values.map((c, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(c).toFixed(1)}`).join('');
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="mt-4 h-14 w-full"
      role="img"
      aria-label="Running total after each settled trade"
    >
      <line
        x1={0}
        x2={W}
        y1={y(start)}
        y2={y(start)}
        stroke="rgba(255,255,255,0.15)"
        strokeDasharray="4 4"
      />
      <path d={d} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 02 The window now
// ---------------------------------------------------------------------------

function NowPanel({
  status,
  trades,
  now,
}: {
  status: Summary['status'];
  trades: Trade[];
  now: number;
}) {
  if (!status) {
    return (
      <div className="glass-panel rounded-2xl p-5 text-sm text-white/60">
        No heartbeat from the bot in the last 90 seconds.
      </div>
    );
  }
  const closeMs = status.close_time ? Date.parse(status.close_time) : null;
  const left = closeMs != null ? Math.max(0, Math.ceil((closeMs - now) / 1000)) : null;
  const into = left != null ? Math.min(WINDOW_SECS, WINDOW_SECS - left) : null;
  const gap = gapRead(status);
  const diff = status.spot != null && status.strike != null ? status.spot - status.strike : null;
  const upMid =
    status.yes_bid_cents != null && status.yes_ask_cents != null
      ? (status.yes_bid_cents + status.yes_ask_cents) / 2
      : null;
  const here = trades.filter((t) => t.ticker === status.ticker);

  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_1.3fr]">
      <div className="glass-panel rounded-2xl p-5">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[11px] uppercase tracking-[0.2em] text-white/60">
            {status.ticker ? <TickerLink ticker={status.ticker} /> : 'Window'}
          </p>
          <p className="text-3xl font-semibold tabular-nums">{left != null ? mmss(left) : '—'}</p>
        </div>
        <WindowBar into={into} />
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <Fact label="BTC">{usd(status.spot)}</Fact>
          <Fact label="Strike">
            {usd(status.strike)}{' '}
            {diff != null && (
              <span className={diff >= 0 ? 'text-vitae-green' : 'text-vitae-red'}>
                {diff >= 0 ? '▲' : '▼'} {usd(Math.abs(diff))}
              </span>
            )}
          </Fact>
          <Fact label="Market says UP">
            {upMid != null ? `${upMid.toFixed(0)}%` : '—'}
            <span className="text-white/50">
              {' '}
              · UP {status.yes_ask_cents ?? '—'}¢ / DOWN {status.no_ask_cents ?? '—'}¢
            </span>
          </Fact>
          <Fact label="Chart model says UP">
            <span className={CYAN}>{status.chart_prob != null ? pct(status.chart_prob) : '—'}</span>
          </Fact>
        </dl>
        {here.length > 0 && (
          <p className="mt-4 text-xs text-white/60">
            In this window:{' '}
            {here.map((t) => (
              <span key={t.id} className={t.live ? 'text-white' : CYAN}>
                {upDown(t.side)} {t.count}× at {t.priceCents}¢ ({ruleOf(t)}){' '}
              </span>
            ))}
          </p>
        )}
      </div>
      <GapVerdict
        gap={gap}
        secondsLeft={left}
        betThisWindow={here.some((t) => !t.live && ruleOf(t) === 'gap')}
      />
    </div>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt className="text-[10px] uppercase tracking-[0.18em] text-white/50">{label}</dt>
    <dd className="mt-0.5 font-semibold">{children}</dd>
  </div>
);

/** The 15 minutes as a bar, with the gap rule's 12-to-5-minutes-left betting zone marked. */
function WindowBar({ into }: { into: number | null }) {
  const zoneFrom = ((WINDOW_SECS - GAP.maxSecsLeft) / WINDOW_SECS) * 100;
  const zoneTo = ((WINDOW_SECS - GAP.minSecsLeft) / WINDOW_SECS) * 100;
  return (
    <div className="mt-3">
      <div className="relative h-2 overflow-hidden rounded-full bg-white/10">
        <div
          className="absolute inset-y-0 bg-vitae-cyan/20"
          style={{ left: `${zoneFrom}%`, width: `${zoneTo - zoneFrom}%` }}
        />
        {into != null && (
          <div
            className="absolute inset-y-0 left-0 bg-vitae-green/70"
            style={{ width: `${(into / WINDOW_SECS) * 100}%` }}
          />
        )}
      </div>
      <div className="mt-1 flex justify-between text-[10px] uppercase tracking-[0.15em] text-white/40">
        <span>open</span>
        <span className="text-vitae-cyan/70">bets 12 → 5 min left</span>
        <span>close</span>
      </div>
    </div>
  );
}

function GapVerdict({
  gap,
  secondsLeft,
  betThisWindow,
}: {
  gap: GapRead | null;
  secondsLeft: number | null;
  betThisWindow: boolean;
}) {
  const bar = GAP.minEdge * 100;
  let headline: string;
  let detail: string;
  let box = 'border-white/10';
  let headClass = 'text-white/70';
  if (!gap) {
    headline = 'Waiting for the chart model';
    detail =
      secondsLeft != null && (secondsLeft > GAP.maxSecsLeft || secondsLeft < GAP.minSecsLeft)
        ? 'The chart model reads from 12 to 5 minutes left; outside that the gap rule sits out.'
        : 'No chart reading on the latest heartbeat yet.';
  } else if (betThisWindow) {
    headline = 'Bet placed';
    detail = `The gap rule has made its one $${GAP.stakeDollars} bet for this window and waits for the next one.`;
    headClass = CYAN;
  } else if (gap.buys) {
    headline = `BUY ${upDown(gap.side)} at ${gap.askCents}¢`;
    detail = `Chart model gives ${upDown(gap.side)} ${pct(gap.side === 'yes' ? gap.chartUp : 1 - gap.chartUp)}; pulled halfway to the market that is ${pct(gap.side === 'yes' ? gap.pUp : 1 - gap.pUp)}, ${gap.edgeCents.toFixed(1)}¢ over the price after the fee (bar ${bar}¢). One $${GAP.stakeDollars} bet on the paper account this window.`;
    box = 'border-vitae-cyan/60 shadow-[0_0_30px_rgba(0,255,255,0.25)]';
    headClass = `${CYAN} [text-shadow:0_0_14px_rgba(0,255,255,0.6)]`;
  } else {
    headline = 'Skip';
    const why = !gap.inTime
      ? 'outside 12 to 5 minutes left'
      : !gap.farEnough
        ? `BTC is within $${GAP.minStrikeDollars} of the strike`
        : !gap.inBand
          ? `${upDown(gap.side)} at ${gap.askCents}¢ is not a 50–95¢ favourite`
          : `best gap is ${gap.edgeCents >= 0 ? '+' : '−'}${Math.abs(gap.edgeCents).toFixed(1)}¢ on ${upDown(gap.side)}, under the ${bar}¢ bar`;
    detail = `No bet: ${why}.`;
  }
  const meter = gap ? Math.max(0, Math.min(1, (gap.edgeCents + bar) / (bar * 3))) : 0;
  return (
    <div className={`glass-panel flex flex-col justify-between rounded-2xl border p-5 ${box}`}>
      <div>
        <p className="text-[11px] uppercase tracking-[0.2em] text-white/60">Gap Rule right now</p>
        <p className={`mt-2 text-3xl font-semibold sm:text-4xl ${headClass}`}>{headline}</p>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-white/70">{detail}</p>
      </div>
      <div className="mt-5">
        <div className="relative h-3 rounded-full bg-white/10">
          <div
            className={`absolute inset-y-0 left-0 rounded-full ${gap?.buys ? 'bg-vitae-cyan' : 'bg-white/40'}`}
            style={{ width: `${meter * 100}%` }}
          />
          <div className="absolute inset-y-[-4px] w-0.5 bg-vitae-cyan" style={{ left: '66.67%' }} />
        </div>
        <div className="mt-1 flex justify-between text-[10px] uppercase tracking-[0.15em] text-white/40">
          <span>−{bar}¢</span>
          <span>0</span>
          <span className="text-vitae-cyan/80">bet at +{bar}¢</span>
          <span>+{bar * 2}¢</span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 03 Chart model vs market
// ---------------------------------------------------------------------------

function ModelVsMarket({
  windows,
  asOf,
  problem,
}: {
  windows: PredictionWindow[] | null;
  asOf: string | null;
  problem: string;
}) {
  const since = asOf ? Date.parse(asOf) - DAY_MS : 0;
  const week = useMemo(() => (windows ? headToHead(windows) : null), [windows]);
  const day = useMemo(() => (windows ? headToHead(windows, since) : null), [windows, since]);
  if (problem) return <p className="text-sm text-vitae-red">{problem}</p>;
  if (!windows || !week || !day) return <p className="text-sm text-white/60">Loading the calls…</p>;
  const recent = windows.slice(0, 12);
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Duel title="Last 24 hours" h={day} />
        <Duel title="Last 7 days" h={week} />
      </div>
      <div className="glass-panel overflow-x-auto rounded-2xl p-4">
        <SubHead>Last 12 windows · chart model (top) and market (bottom) each minute</SubHead>
        <table className="mt-2 w-full min-w-[640px] border-separate border-spacing-1 text-center text-xs">
          <thead className="text-[10px] uppercase tracking-[0.12em] text-white/50">
            <tr>
              <th className="text-left font-medium">Closes</th>
              {CALL_MINUTES.map((m) => (
                <th key={m} className="font-medium">
                  {m}m
                </th>
              ))}
              <th className="font-medium">Result</th>
            </tr>
          </thead>
          <tbody>
            {recent.map((w) => {
              const truth = outcome(w);
              const cell = (call: 'up' | 'down' | null) =>
                !call
                  ? 'bg-white/[0.03] text-white/25'
                  : !truth
                    ? 'bg-white/[0.06] text-white'
                    : call === truth
                      ? 'bg-vitae-green/20 text-vitae-green'
                      : 'bg-vitae-red/20 text-vitae-red';
              const arrow = (call: 'up' | 'down' | null) =>
                call === 'up' ? '▲' : call === 'down' ? '▼' : '·';
              return (
                <tr key={w.ticker}>
                  <td className="whitespace-nowrap text-left text-white/70">
                    {w.closeTime ? clock(Date.parse(w.closeTime)) : '—'}
                  </td>
                  {CALL_MINUTES.map((m) => {
                    const c = chartCall(w.calls[m]);
                    const k = marketCall(w.calls[m]);
                    return (
                      <td key={m} className="p-0">
                        <div className={`rounded-t-md py-0.5 ${cell(c)}`}>{arrow(c)}</div>
                        <div className={`mt-px rounded-b-md py-0.5 opacity-70 ${cell(k)}`}>
                          {arrow(k)}
                        </div>
                      </td>
                    );
                  })}
                  <td className="whitespace-nowrap font-semibold">
                    {truth ? (truth === 'up' ? '▲ UP' : '▼ DOWN') : 'open'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-[11px] text-white/50">
          Calls are read at each whole minute from 14 to 5 minutes left. Updated {hst(asOf)}.
        </p>
      </div>
    </div>
  );
}

function Duel({ title, h }: { title: string; h: HeadToHead }) {
  const lead = h.chartPct != null && h.marketPct != null ? (h.chartPct - h.marketPct) * 100 : null;
  return (
    <div className="glass-panel rounded-2xl p-5">
      <div className="flex items-baseline justify-between">
        <p className="text-[11px] uppercase tracking-[0.2em] text-white/60">{title}</p>
        <p className="text-xs text-white/50">
          {h.calls ? `${h.calls} calls · ${h.windows} windows` : 'no chart calls yet'}
        </p>
      </div>
      <div className="mt-3 space-y-2">
        <Bar label="Chart model" value={h.chartPct} className="bg-vitae-cyan" text={CYAN} />
        <Bar label="Market" value={h.marketPct} className="bg-white/50" text="text-white" />
      </div>
      <p className="mt-3 text-sm text-white/70">
        {lead == null ? (
          'The bot started writing chart-model calls on Dec 9; this fills in as windows settle.'
        ) : (
          <>
            Chart model{' '}
            <span className={tone(Math.round(lead * 10))}>
              {lead >= 0 ? '+' : '−'}
              {Math.abs(lead).toFixed(1)} pts
            </span>{' '}
            vs market. Where they disagreed ({h.disagreed}), the chart model was right{' '}
            {h.disagreed ? pct(h.chartWonDisagreements / h.disagreed) : '—'}.
          </>
        )}
      </p>
    </div>
  );
}

function Bar({
  label,
  value,
  className,
  text,
}: {
  label: string;
  value: number | null;
  className: string;
  text: string;
}) {
  return (
    <div className="grid grid-cols-[7rem_1fr_3.5rem] items-center gap-3 text-sm">
      <span className="text-white/70">{label}</span>
      <div className="h-2.5 rounded-full bg-white/10">
        <div
          className={`h-full rounded-full ${className}`}
          style={{ width: `${(value ?? 0) * 100}%` }}
        />
      </div>
      <span className={`text-right font-semibold ${text}`}>{pct(value, 1)}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 04 Trades and 05 Rules
// ---------------------------------------------------------------------------

type Filter = 'all' | 'paper' | 'live' | 'vps' | 'hand' | 'gap';
/** Each filter's look when on and off: live green, paper cyan, your account orange, hand bets magenta, Risk yellow. */
const CHIP: Record<Filter, [string, string]> = {
  all: ['bg-white/10 text-white', 'text-white/60 hover:text-white'],
  live: ['bg-vitae-green/15 text-vitae-green', 'text-vitae-green/70 hover:text-vitae-green'],
  paper: ['bg-vitae-cyan/15 text-vitae-cyan', 'text-vitae-cyan/70 hover:text-vitae-cyan'],
  vps: ['bg-vitae-orange/15 text-vitae-orange', 'text-vitae-orange/70 hover:text-vitae-orange'],
  hand: [
    'bg-vitae-magenta/15 text-vitae-magenta',
    'text-vitae-magenta/70 hover:text-vitae-magenta',
  ],
  gap: ['bg-vitae-yellow/15 text-vitae-yellow', 'text-vitae-yellow/70 hover:text-vitae-yellow'],
};
const FILTERS: Record<Filter, string> = {
  all: 'All',
  gap: 'RISK',
  paper: 'Paper',
  live: 'Live',
  vps: 'Your Account',
  hand: 'Manual',
};

const CHOP_TONE: Record<ChopLabel, string> = {
  calm: 'text-vitae-green',
  normal: 'text-white/70',
  choppy: 'text-vitae-red',
};
const CHOP_TEXT: Record<ChopLabel, string> = { calm: 'Calm', normal: 'Normal', choppy: 'Choppy' };
const CHOP_MS = 60_000;

/** Calm, normal or choppy for each recent window, keyed by its close in ms (the hour before it opened). */
function useChopLabels(): Record<number, ChopLabel> {
  const [labels, setLabels] = useState<Record<number, ChopLabel>>({});
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/kalshirust/chop');
        if (!res.ok) return;
        const body = (await res.json()) as { labels?: Record<number, ChopLabel> };
        if (!cancelled && body.labels) setLabels(body.labels);
      } catch {
        /* keep the last labels */
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), CHOP_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);
  return labels;
}

function TradeList({
  trades,
  ledger,
  status,
  now,
}: {
  trades: Trade[];
  ledger: LedgerRow[];
  status: Summary['status'];
  now: number;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const windowsByTicker = useMemo(() => new Map(ledger.map((w) => [w.ticker, w])), [ledger]);
  const chop = useChopLabels();
  const rows = trades
    .filter((t) =>
      filter === 'paper'
        ? !t.live && !isRisk(t)
        : filter === 'live'
          ? t.live && t.source !== 'manual' && !isVps(t)
          : filter === 'vps'
            ? isVps(t)
            : filter === 'hand'
              ? t.source === 'manual'
              : filter === 'gap'
                ? ruleOf(t) === 'gap' || isRisk(t)
                : true,
    )
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, TRADE_ROWS);
  return (
    <div className="glass-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap gap-1 border-b border-white/10 p-3 text-[11px] uppercase tracking-[0.18em]">
        {(['all', 'live', 'vps', 'paper', 'hand', 'gap'] as Filter[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            aria-pressed={filter === f}
            className={`rounded-md px-3 py-1.5 ${CHIP[f][filter === f ? 0 : 1]}`}
          >
            {FILTERS[f]}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p className="p-5 text-sm text-white/60">
          No trades here yet. The gap rule bets only when the chart model clears the bar, so quiet
          stretches are expected.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs [&_td]:!px-1.5 [&_td]:!py-1.5 [&_th]:!px-1.5 [&_th]:!py-2">
            <thead className="text-left text-[9px] uppercase tracking-[0.08em] text-white/50">
              <tr>
                <Th>Account</Th>
                <Th>Bought</Th>
                <Th>Window</Th>
                <Th>Market</Th>
                <Th>Rule</Th>
                <Th right>Strike target</Th>
                <Th right>Actual price</Th>
                <Th>Bet</Th>
                <Th>Actual</Th>
                <Th right>Price</Th>
                <Th right>Stake</Th>
                <Th right>Expected earnings (if it wins)</Th>
                <Th right>Result</Th>
                <Th right>P&amp;L</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const won = t.pnlCents != null ? t.pnlCents > 0 : null;
                const hand = t.source === 'manual';
                const risk = !hand && (isRisk(t) || ruleOf(t) === 'gap');
                const color = hand
                  ? 'text-vitae-magenta'
                  : risk
                    ? 'text-vitae-yellow'
                    : t.live
                      ? isVps(t)
                        ? 'text-vitae-orange'
                        : 'text-vitae-green'
                      : CYAN;
                const account = hand
                  ? 'Manual'
                  : risk
                    ? 'Risk'
                    : t.live
                      ? isVps(t)
                        ? 'Yours live'
                        : 'Live'
                      : 'Paper';
                const left = t.closeTime
                  ? Math.round((Date.parse(t.closeTime) - now) / 1000)
                  : null;
                return (
                  <tr key={t.id} className="border-t border-white/5">
                    <Td className={`font-semibold uppercase tracking-[0.12em] ${color}`}>
                      {account}
                    </Td>
                    <Td className="text-white/70">{hst(t.at, true)}</Td>
                    <Td>
                      <TickerLink ticker={t.ticker} />
                    </Td>
                    <Td>
                      {(() => {
                        const label = t.closeTime ? chop[Date.parse(t.closeTime)] : undefined;
                        return label ? (
                          <span className={`text-xs font-semibold ${CHOP_TONE[label]}`}>
                            {CHOP_TEXT[label]}
                          </span>
                        ) : (
                          <span className="text-white/40">—</span>
                        );
                      })()}
                    </Td>
                    <Td className={color}>
                      {hand
                        ? 'Manual'
                        : ruleOf(t) === 'gap'
                          ? 'RISK'
                          : ruleOf(t).replace(/^risk\s+/, '')}
                    </Td>
                    {(() => {
                      const w = t.ticker ? windowsByTicker.get(t.ticker) : undefined;
                      const strike = w?.strike ?? t.strike;
                      const current = t.ticker != null && t.ticker === status?.ticker;
                      const price = w?.settled ?? (current ? (status?.spot ?? null) : null);
                      return (
                        <>
                          <Td right className="text-white/80">
                            {strike != null ? usd(strike) : '—'}
                          </Td>
                          <Td
                            right
                            className={
                              price == null || strike == null
                                ? 'text-white/50'
                                : price > strike
                                  ? 'text-vitae-green'
                                  : 'text-vitae-red'
                            }
                          >
                            {price != null ? usd(price) : '—'}
                            {price != null && w?.settled == null ? (
                              <span className="ml-1 text-[10px] text-white/50">now</span>
                            ) : null}
                          </Td>
                        </>
                      );
                    })()}
                    <Td className="font-semibold">
                      {t.side === 'yes' ? '▲ ' : '▼ '}
                      {upDown(t.side)}
                    </Td>
                    <Td
                      className={`font-semibold ${t.result == null ? 'text-white/50' : t.result === t.side ? 'text-vitae-green' : 'text-vitae-red'}`}
                    >
                      {t.result == null
                        ? 'pending'
                        : `${t.result === 'yes' ? '▲ ' : '▼ '}${upDown(t.result)}`}
                    </Td>
                    <Td right>{t.priceCents != null ? `${t.priceCents}¢` : '—'}</Td>
                    <Td right className={color}>
                      {dollars((t.costCents ?? 0) + (t.feeCents ?? 0))}
                    </Td>
                    <Td right className={color}>
                      {(() => {
                        const e = winProfitCents(t);
                        return e == null ? '—' : signedDollars(e);
                      })()}
                    </Td>
                    <Td right>
                      {won == null ? (
                        <span className="text-white/60">
                          open{left != null && left > 0 ? ` · ${mmss(left)}` : ''}
                        </span>
                      ) : (
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${won ? 'bg-vitae-green/15 text-vitae-green' : 'bg-vitae-red/15 text-vitae-red'}`}
                        >
                          {won ? 'WON' : 'LOST'}
                        </span>
                      )}
                    </Td>
                    <Td right className={`font-semibold ${tone(t.pnlCents)}`}>
                      {t.pnlCents == null ? '—' : signedDollars(t.pnlCents)}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function RuleTable({ trades }: { trades: Trade[] }) {
  const rows = useMemo(() => ruleBoard(trades), [trades]);
  if (rows.length === 0)
    return (
      <p className="text-sm text-white/60">No rule has traded since the HUD was last reset.</p>
    );
  return (
    <div className="glass-panel overflow-x-auto rounded-2xl">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="text-left text-[10px] uppercase tracking-[0.15em] text-white/50">
          <tr>
            <Th>Rule</Th>
            <Th>Account</Th>
            <Th right>Trades</Th>
            <Th right>Won · lost</Th>
            <Th right>Win rate</Th>
            <Th right>P&amp;L</Th>
            <Th right>Avg win · loss</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.paper}-${r.rule}`} className="border-t border-white/5">
              <Td className={`font-semibold ${r.paper ? CYAN : 'text-white'}`}>{r.rule}</Td>
              <Td className={r.paper ? CYAN : 'text-white/60'}>{r.paper ? 'paper' : 'live'}</Td>
              <Td right>
                {r.trades}
                {r.open ? <span className="text-white/50"> ({r.open} open)</span> : null}
              </Td>
              <Td right>
                <span className="text-vitae-green">{r.wins}</span>
                <span className="text-white/40"> · </span>
                <span className="text-vitae-red">{r.losses}</span>
              </Td>
              <Td right>{pct(r.winRate)}</Td>
              <Td right className={`font-semibold ${tone(r.settled ? r.pnlCents : null)}`}>
                {signedDollars(r.pnlCents)}
              </Td>
              <Td right className="text-white/60">
                {signedDollars(r.avgWinCents)} · {signedDollars(r.avgLossCents)}
              </Td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
