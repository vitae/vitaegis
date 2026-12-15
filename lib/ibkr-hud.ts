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
