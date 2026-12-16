// /ibkr: reads the Rust engine's append-only ibkr_events and the research layer's ibkr_research
// rows (vitae/ibkr, ibkr-options-bot/supabase/001_ibkr_engine.sql) and turns them into the HUD.

export type IbkrEventKind =
  | 'start'
  | 'stop'
  | 'heartbeat'
  | 'intent'
  | 'approved'
  | 'rejected'
  | 'execution';

export interface IbkrEvent {
  id: number;
  at: string;
  kind: IbkrEventKind;
  mode: 'SHADOW' | 'PAPER';
  idempotency_key: string | null;
  underlying: string | null;
  detail: Record<string, unknown>;
}

export interface IbkrResearch {
  id: number;
  at: string;
  kind: 'journal' | 'market' | 'crypto' | 'rule';
  title: string;
  body: string;
  status: 'testing' | 'passed' | 'failed' | null;
}

export interface Leg {
  right: 'CALL' | 'PUT';
  strike: number;
  expiry: string;
  contracts: number;
}

export type Decision = 'pending' | 'approved' | 'rejected';

export interface Call {
  key: string;
  underlying: string;
  at: string;
  mode: string;
  structure: string;
  legs: string;
  expiry: string | null;
  limit: number | null;
  closing: boolean;
  rationale: string;
  decision: Decision;
  reason: string | null;
  code: string | null;
  spreads: number | null;
  maxLoss: number | null;
  execution: string | null;
}

export interface Engine {
  online: boolean;
  mode: string | null;
  lastSeen: string | null;
  ageSecs: number | null;
  stream: boolean;
  locked: boolean;
  calendarLoaded: boolean;
  error: string | null;
}

export interface Account {
  netLiq: number;
  dayPnl: number;
  weekPnl: number;
  delta: number;
  gamma: number;
  vega: number;
  openPositions: number;
}

export interface HudState {
  engine: Engine;
  account: Account | null;
  calls: Call[];
  counts: { intents: number; approved: number; rejected: number; filled: number };
  rejects: Array<{ code: string; count: number }>;
}

/** A heartbeat older than this means the engine is not running. It beats every 15 seconds. */
export const OFFLINE_AFTER_SECS = 120;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

const STRUCTURE: Record<string, string> = {
  vertical_spread: 'vertical',
  iron_condor: 'iron condor',
  butterfly: 'butterfly',
  long_option: 'long',
};

/** Names a spread the way a trader would: "bull put 600/595", "iron condor 580/585/615/620". */
export function describe(structure: string, legs: Leg[], limit: number | null): string {
  const strikes = [...legs]
    .sort((a, b) => a.strike - b.strike)
    .map((l) => l.strike)
    .join('/');
  if (structure === 'vertical_spread' && legs.length === 2) {
    const right = legs[0].right === 'CALL' ? 'call' : 'put';
    const credit = (limit ?? 0) < 0;
    const bull = right === 'put' ? credit : !credit;
    return `${bull ? 'bull' : 'bear'} ${right} ${strikes}`;
  }
  if (structure === 'long_option' && legs.length === 1) {
    return `long ${legs[0].right === 'CALL' ? 'call' : 'put'} ${strikes}`;
  }
  return `${STRUCTURE[structure] ?? structure} ${strikes}`;
}

function legsOf(v: unknown): Leg[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((l) => {
    const o = l as Record<string, unknown>;
    const strike = num(o.strike);
    const contracts = num(o.contracts);
    const right = o.right === 'CALL' || o.right === 'PUT' ? o.right : null;
    const expiry = str(o.expiry);
    return strike !== null && contracts !== null && right && expiry
      ? [{ right, strike, expiry, contracts }]
      : [];
  });
}

function execution(detail: Record<string, unknown>): string {
  if (typeof detail.error === 'string') return `error: ${detail.error}`;
  const o = detail.outcome as Record<string, unknown> | undefined;
  if (!o) return 'unknown';
  if ('Filled' in o) {
    const f = o.Filled as Record<string, unknown>;
    const p = num(f.price);
    return p === null ? 'filled' : `filled @ ${p.toFixed(2)}`;
  }
  if ('Unfilled' in o) return 'not filled, cancelled';
  if ('Ended' in o)
    return `ended: ${String((o.Ended as Record<string, unknown>).state ?? '')}`.toLowerCase();
  return 'unknown';
}

/** Events in any order in, the HUD out. Newest calls first. */
export function summarize(events: IbkrEvent[], now: Date): HudState {
  const sorted = [...events].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);
  const calls = new Map<string, Call>();
  let beat: IbkrEvent | null = null;
  let okBeat: IbkrEvent | null = null;
  let lastAny: IbkrEvent | null = null;
  const rejects = new Map<string, number>();

  for (const e of sorted) {
    lastAny = e;
    if (e.kind === 'heartbeat') {
      beat = e;
      if (e.detail.ok === true) okBeat = e;
      continue;
    }
    const key = e.idempotency_key;
    if (!key) continue;
    if (e.kind === 'intent') {
      const d = e.detail;
      const legs = legsOf(d.legs);
      const limit = num(d.limit_price);
      const structure = str(d.structure) ?? '';
      calls.set(key, {
        key,
        underlying: e.underlying ?? str(d.underlying) ?? '',
        at: e.at,
        mode: e.mode,
        structure,
        legs: describe(structure, legs, limit),
        expiry: legs[0]?.expiry ?? null,
        limit,
        closing: d.is_closing === true,
        rationale: str(d.rationale) ?? '',
        decision: 'pending',
        reason: null,
        code: null,
        spreads: null,
        maxLoss: null,
        execution: null,
      });
      continue;
    }
    const c = calls.get(key);
    if (!c) continue;
    if (e.kind === 'approved') {
      c.decision = 'approved';
      c.spreads = num(e.detail.spreads);
      c.maxLoss = num(e.detail.max_loss_usd);
    } else if (e.kind === 'rejected') {
      c.decision = 'rejected';
      c.reason = str(e.detail.reason);
      c.code = (str(e.detail.code) ?? 'Unknown').split(/[ ({]/)[0];
      rejects.set(c.code, (rejects.get(c.code) ?? 0) + 1);
    } else if (e.kind === 'execution') {
      c.execution = execution(e.detail);
    }
  }

  const seen = beat ?? lastAny;
  const ageSecs = seen
    ? Math.max(0, Math.round((now.getTime() - Date.parse(seen.at)) / 1000))
    : null;
  const ok = okBeat?.detail ?? {};
  const list = [...calls.values()].sort((a, b) => b.at.localeCompare(a.at));

  return {
    engine: {
      online:
        beat !== null &&
        beat.detail.ok === true &&
        ageSecs !== null &&
        ageSecs <= OFFLINE_AFTER_SECS,
      mode: seen?.mode ?? null,
      lastSeen: seen?.at ?? null,
      ageSecs,
      stream: beat?.detail.stream === true,
      locked: beat?.detail.locked === true,
      calendarLoaded: beat?.detail.calendar_loaded === true,
      error:
        beat && beat.detail.ok === false ? (str(beat.detail.error) ?? 'heartbeat failed') : null,
    },
    account: okBeat
      ? {
          netLiq: num(ok.net_liquidation_usd) ?? 0,
          dayPnl: num(ok.day_pnl_usd) ?? 0,
          weekPnl: num(ok.week_pnl_usd) ?? 0,
          delta: num(ok.net_delta) ?? 0,
          gamma: num(ok.net_gamma) ?? 0,
          vega: num(ok.net_vega) ?? 0,
          openPositions: num(ok.open_positions) ?? 0,
        }
      : null,
    calls: list,
    counts: {
      intents: list.length,
      approved: list.filter((c) => c.decision === 'approved').length,
      rejected: list.filter((c) => c.decision === 'rejected').length,
      filled: list.filter((c) => c.execution?.startsWith('filled')).length,
    },
    rejects: [...rejects.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count),
  };
}

/** Plain-English labels for the engine's RiskGate rejection codes. */
export const REJECT_LABEL: Record<string, string> = {
  KillSwitch: 'kill switch on',
  DuplicateOrder: 'duplicate key',
  Malformed: 'not a defined-risk shape',
  UnderlyingNotAllowed: 'not on the allowlist',
  StaleData: 'stale data',
  MissingQuote: 'no quote',
  NotAClose: 'close that is not a close',
  WeeklyDrawdownLock: 'weekly −5% lock',
  DailyLossHalt: 'daily −2.5% halt',
  NoEventCalendar: 'no event calendar',
  EventRisk: 'earnings / FOMC / CPI',
  DteTooLow: 'too close to expiry',
  IlliquidLeg: 'illiquid leg',
  IlliquidPackage: 'illiquid spread',
  LimitOutsideMarket: 'limit outside market',
  VolRegime: 'credit in low vol',
  MaxRiskPerTradeExceeded: 'over per-trade risk',
  GreeksLimitBreached: 'greeks cap',
};

export interface DeskBeat {
  at: string;
  mode: string | null;
  gateway: string | null;
  market_open: boolean | null;
  net_liq: number | null;
  buying_power: number | null;
  day_pnl: number | null;
  open_risk: number | null;
  open_positions: number | null;
  working_orders: number | null;
  kill: boolean | null;
  note: string | null;
}

export interface DeskSignal {
  id: number;
  at: string;
  run_id: string;
  mode: string | null;
  symbol: string;
  trend: string | null;
  structure: string | null;
  expiry: string | null;
  price: number | null;
  is_credit: boolean | null;
  max_loss: number | null;
  breakeven?: number | null;
  spot?: number | null;
  market_odds: number | null;
  model_odds: number | null;
  edge: number | null;
  verdict: string;
  reasons: unknown;
}

export interface DeskOrder {
  order_key: string;
  at: string;
  symbol: string;
  structure: string | null;
  action: string;
  contracts: number;
  limit_price: number | null;
  status: string;
  fill_price: number | null;
  reason: string | null;
}

export interface DeskPosition {
  position_key: string;
  symbol: string;
  structure: string | null;
  expiry: string | null;
  contracts: number;
  is_credit: boolean | null;
  entry_price: number | null;
  mark: number | null;
  pnl: number | null;
  max_loss: number | null;
  opened_at: string | null;
}

export interface Plan {
  id: number;
  at: string;
  symbol: string;
  trend: string;
  structure: string;
  expiry: string | null;
  price: number | null;
  credit: boolean;
  maxLoss: number | null;
  breakeven: number | null;
  spot: number | null;
  market: number | null;
  model: number | null;
  edge: number | null;
  verdict: 'ENTER' | 'WATCH' | 'SKIP';
  reasons: string[];
}

export interface DeskState {
  online: boolean;
  mode: string | null;
  lastSeen: string | null;
  ageSecs: number | null;
  gateway: string | null;
  marketOpen: boolean;
  kill: boolean;
  note: string | null;
  account: {
    netLiq: number;
    buyingPower: number;
    dayPnl: number;
    openRisk: number;
    openPositions: number;
    workingOrders: number;
  } | null;
  lastScan: string | null;
  watchlist: string[];
  plans: Plan[];
  counts: { enter: number; watch: number; skip: number };
  orders: DeskOrder[];
  positions: DeskPosition[];
}

const VERDICT_ORDER = { ENTER: 0, WATCH: 1, SKIP: 2 } as const;

/** The Python desk's own tables in, what it is planning out: each symbol's newest scan only. */
export function summarizeDesk(
  beats: DeskBeat[],
  signals: DeskSignal[],
  orders: DeskOrder[],
  positions: DeskPosition[],
  now: Date,
  watchlist: unknown = [],
): DeskState {
  const beat = [...beats].sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  const ageSecs = beat
    ? Math.max(0, Math.round((now.getTime() - Date.parse(beat.at)) / 1000))
    : null;

  const newestRun = new Map<string, string>();
  for (const s of signals) {
    const seen = newestRun.get(s.symbol);
    if (!seen || s.run_id > seen) newestRun.set(s.symbol, s.run_id);
  }
  const plans: Plan[] = signals
    .filter((s) => newestRun.get(s.symbol) === s.run_id)
    .map((s) => ({
      id: s.id,
      at: s.at,
      symbol: s.symbol,
      trend: s.trend ?? '',
      structure: s.structure ?? '',
      expiry: s.expiry,
      price: num(s.price),
      credit: s.is_credit === true,
      maxLoss: num(s.max_loss),
      breakeven: num(s.breakeven),
      spot: num(s.spot),
      market: num(s.market_odds),
      model: num(s.model_odds),
      edge: num(s.edge),
      verdict: s.verdict === 'ENTER' || s.verdict === 'WATCH' ? s.verdict : 'SKIP',
      reasons: Array.isArray(s.reasons)
        ? s.reasons.filter((r): r is string => typeof r === 'string')
        : [],
    }));
  plans.sort(
    (a, b) =>
      VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] ||
      (b.edge ?? -1e9) - (a.edge ?? -1e9) ||
      a.symbol.localeCompare(b.symbol),
  );
  const lastScan = signals.reduce<string | null>((m, s) => (!m || s.at > m ? s.at : m), null);

  return {
    online: beat !== null && ageSecs !== null && ageSecs <= OFFLINE_AFTER_SECS,
    mode: beat?.mode ?? null,
    lastSeen: beat?.at ?? null,
    ageSecs,
    gateway: beat?.gateway ?? null,
    marketOpen: beat?.market_open === true,
    kill: beat?.kill === true,
    note: beat?.note || null,
    account:
      beat && num(beat.net_liq) !== null
        ? {
            netLiq: num(beat.net_liq) ?? 0,
            buyingPower: num(beat.buying_power) ?? 0,
            dayPnl: num(beat.day_pnl) ?? 0,
            openRisk: num(beat.open_risk) ?? 0,
            openPositions: num(beat.open_positions) ?? 0,
            workingOrders: num(beat.working_orders) ?? 0,
          }
        : null,
    lastScan,
    watchlist: Array.isArray(watchlist)
      ? watchlist.filter((w): w is string => typeof w === 'string').map((w) => w.toUpperCase())
      : [],
    plans,
    counts: {
      enter: plans.filter((p) => p.verdict === 'ENTER').length,
      watch: plans.filter((p) => p.verdict === 'WATCH').length,
      skip: plans.filter((p) => p.verdict === 'SKIP').length,
    },
    orders: orders.filter((o) => o.status === 'working'),
    positions,
  };
}
