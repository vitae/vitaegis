/** Calm vs choppy gauge: how often BTC crossed the strike per 15-minute window over the last hour (4 settled windows),
 * against the normal level, and how the bot's bets did under each label. Describes the market; not a betting signal. */

export type ChopLabel = 'calm' | 'normal' | 'choppy';

export interface ChopWindow {
  close_time: string;
  crosses: number;
  open_spot?: number | null;
  close_spot?: number | null;
}

/** A fitted bet, for the trend signal's record. */
export interface TrendBet {
  close_time: string;
  side: 'yes' | 'no';
  won: boolean;
  pnl_cents: number;
  cost_cents: number;
}

export interface TrendRow {
  withTrend: boolean;
  bets: number;
  wins: number;
  pnlCents: number;
  costCents: number;
}

export interface ChopBet {
  close_time: string;
  account: 'live' | 'paper';
  won: boolean;
  pnl_cents: number;
  cost_cents: number;
}

export interface ChopScoreRow {
  account: 'live' | 'paper';
  label: ChopLabel;
  bets: number;
  wins: number;
  pnlCents: number;
  costCents: number;
}

export interface ChopSummary {
  hourAvg: number | null;
  label: ChopLabel | null;
  normalAvg: number | null;
  recent: ChopWindow[];
  score: ChopScoreRow[];
  /** BTC's move over the 3 settled windows before the next close, in dollars (null if one is missing). */
  trendDollars: number | null;
  trendRecord: TrendRow[];
  /** Calm, normal or choppy for each window of the last LABEL_WINDOWS (and the one now open), keyed by its close in ms:
   * the label of the hour before it opened, as a bet on it saw the market. */
  labels: Record<number, ChopLabel>;
}

const TREND_WINDOWS = 3;
const LABEL_WINDOWS = 192;

export const CALM_MAX = 1.5;
export const CHOPPY_MIN = 2.75;
const HOUR_WINDOWS = 4;
const WINDOW_MS = 15 * 60_000;

export function chopLabel(avg: number): ChopLabel {
  if (avg <= CALM_MAX) return 'calm';
  if (avg >= CHOPPY_MIN) return 'choppy';
  return 'normal';
}

/** Average crosses of the HOUR_WINDOWS windows that closed in the hour before `closeMs`, or null if any is missing. */
function hourBefore(byClose: Map<number, number>, closeMs: number): number | null {
  let sum = 0;
  for (let i = 1; i <= HOUR_WINDOWS; i++) {
    const c = byClose.get(closeMs - i * WINDOW_MS);
    if (c === undefined) return null;
    sum += c;
  }
  return sum / HOUR_WINDOWS;
}

/** BTC's dollar move over the TREND_WINDOWS windows that closed before `closeMs`, or null if any is missing. */
function trendBefore(byClose: Map<number, ChopWindow>, closeMs: number): number | null {
  let sum = 0;
  for (let i = 1; i <= TREND_WINDOWS; i++) {
    const w = byClose.get(closeMs - i * WINDOW_MS);
    if (!w || w.open_spot == null || w.close_spot == null) return null;
    sum += w.close_spot - w.open_spot;
  }
  return sum;
}

export function trendRecord(windows: ChopWindow[], bets: TrendBet[]): TrendRow[] {
  const byClose = new Map(windows.map((w) => [Date.parse(w.close_time), w]));
  const rows = new Map<boolean, TrendRow>();
  for (const b of bets) {
    const t = trendBefore(byClose, Date.parse(b.close_time));
    if (t === null || t === 0) continue;
    const withTrend = t > 0 === (b.side === 'yes');
    const r = rows.get(withTrend) ?? { withTrend, bets: 0, wins: 0, pnlCents: 0, costCents: 0 };
    r.bets += 1;
    r.wins += b.won ? 1 : 0;
    r.pnlCents += b.pnl_cents;
    r.costCents += b.cost_cents;
    rows.set(withTrend, r);
  }
  return [true, false].flatMap((k) => (rows.has(k) ? [rows.get(k)!] : []));
}

export function chopSummary(
  windows: ChopWindow[],
  bets: ChopBet[],
  nowMs: number,
  trendBets: TrendBet[] = [],
): ChopSummary {
  const sorted = [...windows].sort((a, b) => Date.parse(a.close_time) - Date.parse(b.close_time));
  const byClose = new Map(sorted.map((w) => [Date.parse(w.close_time), w.crosses]));
  const nextClose = Math.ceil(nowMs / WINDOW_MS) * WINDOW_MS;
  const hourAvg = hourBefore(byClose, nextClose);
  const normalAvg = sorted.length
    ? sorted.reduce((s, w) => s + w.crosses, 0) / sorted.length
    : null;

  const rows = new Map<string, ChopScoreRow>();
  for (const b of bets) {
    const avg = hourBefore(byClose, Date.parse(b.close_time));
    if (avg === null) continue;
    const label = chopLabel(avg);
    const key = `${b.account}|${label}`;
    const r = rows.get(key) ?? {
      account: b.account,
      label,
      bets: 0,
      wins: 0,
      pnlCents: 0,
      costCents: 0,
    };
    r.bets += 1;
    r.wins += b.won ? 1 : 0;
    r.pnlCents += b.pnl_cents;
    r.costCents += b.cost_cents;
    rows.set(key, r);
  }
  const order: ChopLabel[] = ['calm', 'normal', 'choppy'];
  const score = [...rows.values()].sort(
    (a, b) => a.account.localeCompare(b.account) || order.indexOf(a.label) - order.indexOf(b.label),
  );

  return {
    hourAvg,
    label: hourAvg === null ? null : chopLabel(hourAvg),
    normalAvg,
    recent: sorted.slice(-12),
    score,
    trendDollars: trendBefore(new Map(sorted.map((w) => [Date.parse(w.close_time), w])), nextClose),
    trendRecord: trendRecord(sorted, trendBets),
    labels: Object.fromEntries(
      [...sorted.slice(-LABEL_WINDOWS).map((w) => Date.parse(w.close_time)), nextClose].flatMap(
        (c) => {
          const avg = hourBefore(byClose, c);
          return avg === null ? [] : [[c, chopLabel(avg)]];
        },
      ),
    ),
  };
}
