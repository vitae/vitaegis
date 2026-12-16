/** What the /kalshirust HUD leads with: each rule's record, the paper balance over time, and the gap rule's read of the window now. */

import type { KalshirustEvent, Trade } from './kalshirust';
import {
  CALL_MINUTES,
  chartCall,
  marketCall,
  outcome,
  type PredictionWindow,
} from './kalshirust-predictions';

/** The gap rule's bar, mirrored from kalshiRUST/src/main.rs (GAP_*). */
export const GAP = {
  minEdge: 0.08,
  minPrice: 0.5,
  maxPrice: 0.95,
  minSecsLeft: 300,
  maxSecsLeft: 720,
  minStrikeDollars: 50,
  marketWeight: 0.5,
  stakeDollars: 10,
} as const;

const takerFee = (p: number) => 0.07 * p * (1 - p);

/** The rule a trade came from: the bot's note up to its first " |", without "paper " or " rule"; the learning model's
 * paper buys show as "sim 1", "sim 2" and "sim 3" (owner, Dec 12) and its real-money buys as "live 1", "live 2" and "live 3" (owner, Dec 15); the paper account's "sim pullback" shows as "sim pb" (owner, Dec 16). */
export function ruleOf(t: Pick<Trade, 'note' | 'slot'>): string {
  const head = (t.note ?? '').split(' |')[0].trim().toLowerCase();
  const rule = head
    .replace(/^paper\s+/, '')
    .replace(/\s+rule$/, '')
    .replace(/^sim learning model buy (\d+)$/, 'sim $1')
    .replace(/^learning model buy (\d+)$/, 'live $1')
    .replace(/^sim pullback$/, 'sim pb');
  return rule || t.slot;
}

/** What a bet makes if its side wins: $1 a contract, less the stake and Kalshi's fee. Null without a count. */
export function winProfitCents(t: Pick<Trade, 'count' | 'costCents' | 'feeCents'>): number | null {
  if (!t.count) return null;
  return t.count * 100 - (t.costCents ?? 0) - (t.feeCents ?? 0);
}

export interface TradeRecord {
  trades: number;
  open: number;
  settled: number;
  wins: number;
  losses: number;
  winRate: number | null;
  pnlCents: number;
  stakedCents: number;
  avgWinCents: number | null;
  avgLossCents: number | null;
}

/** Wins, losses and profit after fees. A trade that nets zero or less is a loss. */
export function record(trades: Pick<Trade, 'pnlCents' | 'settledAt' | 'costCents'>[]): TradeRecord {
  const settled = trades.filter((t) => t.settledAt != null && t.pnlCents != null);
  const wins = settled.filter((t) => (t.pnlCents as number) > 0);
  const losses = settled.filter((t) => (t.pnlCents as number) <= 0);
  const sum = (xs: typeof settled) => xs.reduce((a, t) => a + (t.pnlCents as number), 0);
  return {
    trades: trades.length,
    open: trades.length - settled.length,
    settled: settled.length,
    wins: wins.length,
    losses: losses.length,
    winRate: settled.length ? wins.length / settled.length : null,
    pnlCents: sum(settled),
    stakedCents: settled.reduce((a, t) => a + (t.costCents ?? 0), 0),
    avgWinCents: wins.length ? sum(wins) / wins.length : null,
    avgLossCents: losses.length ? sum(losses) / losses.length : null,
  };
}

export interface RuleScore extends TradeRecord {
  rule: string;
  paper: boolean;
}

/** One line per rule and account, best profit first. */
export function ruleBoard(trades: Trade[]): RuleScore[] {
  const groups = new Map<string, Trade[]>();
  for (const t of trades) {
    const key = `${t.live ? 'live' : 'paper'}:${ruleOf(t)}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return [...groups.entries()]
    .map(([key, ts]) => ({
      rule: key.slice(key.indexOf(':') + 1),
      paper: key.startsWith('paper'),
      ...record(ts),
    }))
    .sort((a, b) => b.pnlCents - a.pnlCents || b.trades - a.trades);
}

/** Trades settled in the `ms` before `now`, and the ones still open. */
export const within = <T extends Pick<Trade, 'settledAt'>>(trades: T[], ms: number, now: number) =>
  trades.filter((t) => t.settledAt == null || now - Date.parse(t.settledAt) < ms);

/** The paper balance after each settled trade, from the starting bankroll, oldest first. */
export function balanceCurve(
  trades: Pick<Trade, 'settledAt' | 'pnlCents'>[],
  startCents: number,
): { t: number; cents: number }[] {
  let cents = startCents;
  return trades
    .filter((t) => t.settledAt != null && t.pnlCents != null)
    .map((t) => ({ t: Date.parse(t.settledAt as string), pnl: t.pnlCents as number }))
    .sort((a, b) => a.t - b.t)
    .map((p) => ({ t: p.t, cents: (cents += p.pnl) }));
}

export interface GapRead {
  /** The chart model's own chance of UP. */
  chartUp: number;
  /** That chance pulled halfway to the market's mid, which is what the rule tests. */
  pUp: number;
  /** The side the chart model likes better against its ask, and that ask. */
  side: 'yes' | 'no';
  askCents: number;
  /** The chart model's chance of that side, less the ask and the taker fee, in cents. */
  edgeCents: number;
  /** Inside 12 to 5 minutes left. */
  inTime: boolean;
  /** BTC at least $50 from the strike. */
  farEnough: boolean;
  /** The ask is a favourite (50c to 95c). */
  inBand: boolean;
  /** Every condition met: the gap rule buys this side now. */
  buys: boolean;
}

/** The gap rule's read of a heartbeat: which side it would buy and by how much it clears the 8c bar. */
export function gapRead(
  s: Pick<
    KalshirustEvent,
    'chart_prob' | 'yes_bid_cents' | 'yes_ask_cents' | 'seconds_to_close' | 'spot' | 'strike'
  > | null,
): GapRead | null {
  const chartUp = s?.chart_prob;
  if (s == null || chartUp == null || s.yes_ask_cents == null || s.yes_bid_cents == null)
    return null;
  const mid = (s.yes_bid_cents + s.yes_ask_cents) / 200;
  const pUp = mid + GAP.marketWeight * (chartUp - mid);
  const yesAsk = s.yes_ask_cents / 100;
  const noAsk = 1 - s.yes_bid_cents / 100;
  const edge = (p: number, ask: number) => p - ask - takerFee(ask);
  const inBand = (ask: number) => ask >= GAP.minPrice - 1e-9 && ask <= GAP.maxPrice + 1e-9;
  const yes = { side: 'yes' as const, ask: yesAsk, edge: edge(pUp, yesAsk) };
  const no = { side: 'no' as const, ask: noAsk, edge: edge(1 - pUp, noAsk) };
  const pick =
    inBand(yes.ask) && !inBand(no.ask)
      ? yes
      : inBand(no.ask) && !inBand(yes.ask)
        ? no
        : yes.edge >= no.edge
          ? yes
          : no;
  const secs = s.seconds_to_close;
  const inTime = secs != null && secs >= GAP.minSecsLeft && secs <= GAP.maxSecsLeft;
  const farEnough =
    s.spot != null && s.strike != null && Math.abs(s.spot - s.strike) >= GAP.minStrikeDollars;
  return {
    chartUp,
    pUp,
    side: pick.side,
    askCents: Math.round(pick.ask * 100),
    edgeCents: pick.edge * 100,
    inTime,
    farEnough,
    inBand: inBand(pick.ask),
    buys: inTime && farEnough && inBand(pick.ask) && pick.edge >= GAP.minEdge - 1e-9,
  };
}

export interface HeadToHead {
  /** Minute-calls where both the chart model and the market made a call on a settled window. */
  calls: number;
  windows: number;
  chartRight: number;
  marketRight: number;
  chartPct: number | null;
  marketPct: number | null;
  /** Calls where the two disagreed, and how often the chart model was the one right. */
  disagreed: number;
  chartWonDisagreements: number;
}

/** The chart model against the market favourite on the same minutes of the same settled windows. */
export function headToHead(windows: PredictionWindow[], sinceMs = 0): HeadToHead {
  let calls = 0;
  let chartRight = 0;
  let marketRight = 0;
  let disagreed = 0;
  let chartWonDisagreements = 0;
  const seen = new Set<string>();
  for (const w of windows) {
    const truth = outcome(w);
    if (!truth || (sinceMs && Date.parse(w.closeTime ?? '') < sinceMs)) continue;
    for (const m of CALL_MINUTES) {
      const chart = chartCall(w.calls[m]);
      const market = marketCall(w.calls[m]);
      if (!chart || !market) continue;
      calls += 1;
      seen.add(w.ticker);
      if (chart === truth) chartRight += 1;
      if (market === truth) marketRight += 1;
      if (chart !== market) {
        disagreed += 1;
        if (chart === truth) chartWonDisagreements += 1;
      }
    }
  }
  return {
    calls,
    windows: seen.size,
    chartRight,
    marketRight,
    chartPct: calls ? chartRight / calls : null,
    marketPct: calls ? marketRight / calls : null,
    disagreed,
    chartWonDisagreements,
  };
}
