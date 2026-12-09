/** The bot's up/down call for every BTC 15-minute window, scored against how the window settled. */

export type Direction = 'up' | 'down';

/** First and last minute-left marks a call is read at: from the window's start until 5 minutes are left. */
export const CALL_FIRST_MIN = 14;
export const CALL_LAST_MIN = 5;
export const CALL_MINUTES = Array.from(
  { length: CALL_FIRST_MIN - CALL_LAST_MIN + 1 },
  (_, i) => CALL_FIRST_MIN - i,
);

/** The bot's heartbeat nearest a whole minute left. */
export interface CallPoint {
  /** The bot's chance the window closes at or above its strike. */
  p: number | null;
  /** The gap rule's chart-only chance of UP, with no Kalshi price in it (from Dec 9). */
  c?: number | null;
  bid: number | null;
  ask: number | null;
  spot: number | null;
  strike: number | null;
}

export interface PredictionWindow {
  ticker: string;
  closeTime: string | null;
  result: 'yes' | 'no' | null;
  /** Keyed by whole minutes left, 14 down to 5. */
  calls: Record<number, CallPoint>;
}

export interface MinuteScore {
  mins: number;
  windows: number;
  botRight: number;
  botPct: number | null;
  marketWindows: number;
  marketRight: number;
  marketPct: number | null;
  chartWindows: number;
  chartRight: number;
  chartPct: number | null;
}

const lean = (p: number | null | undefined): Direction | null => {
  if (p == null || !Number.isFinite(p) || p === 0.5) return null;
  return p > 0.5 ? 'up' : 'down';
};

export const botCall = (c: CallPoint | undefined): Direction | null => lean(c?.p);

/** The chart-only model's call, independent of Kalshi's price. */
export const chartCall = (c: CallPoint | undefined): Direction | null => lean(c?.c);

/** The side Kalshi's mid price favours, or none at 50c. */
export const marketCall = (c: CallPoint | undefined): Direction | null => {
  if (c?.bid == null || c.ask == null) return null;
  const mid = (c.bid + c.ask) / 2;
  if (mid === 50) return null;
  return mid > 50 ? 'up' : 'down';
};

export const outcome = (w: PredictionWindow): Direction | null =>
  w.result === 'yes' ? 'up' : w.result === 'no' ? 'down' : null;

/** Accuracy at each minute left over settled windows closing at or after `sinceMs`. */
export function scoreByMinute(windows: PredictionWindow[], sinceMs = 0): MinuteScore[] {
  const settled = windows.filter(
    (w) => outcome(w) != null && (!sinceMs || Date.parse(w.closeTime ?? '') >= sinceMs),
  );
  return CALL_MINUTES.map((mins) => {
    let windowsN = 0;
    let botRight = 0;
    let marketWindows = 0;
    let marketRight = 0;
    let chartWindows = 0;
    let chartRight = 0;
    for (const w of settled) {
      const truth = outcome(w);
      const bot = botCall(w.calls[mins]);
      if (bot) {
        windowsN += 1;
        if (bot === truth) botRight += 1;
      }
      const market = marketCall(w.calls[mins]);
      if (market) {
        marketWindows += 1;
        if (market === truth) marketRight += 1;
      }
      const chart = chartCall(w.calls[mins]);
      if (chart) {
        chartWindows += 1;
        if (chart === truth) chartRight += 1;
      }
    }
    return {
      mins,
      windows: windowsN,
      botRight,
      botPct: windowsN ? botRight / windowsN : null,
      marketWindows,
      marketRight,
      marketPct: marketWindows ? marketRight / marketWindows : null,
      chartWindows,
      chartRight,
      chartPct: chartWindows ? chartRight / chartWindows : null,
    };
  });
}

/**
 * How early the call settled on the right answer: the most minutes left from which every call
 * through 5 minutes left was right, or null if the 5-minute call was wrong or missing.
 */
export function lockedFrom(w: PredictionWindow): number | null {
  const truth = outcome(w);
  if (!truth) return null;
  let locked: number | null = null;
  for (const mins of [...CALL_MINUTES].reverse()) {
    if (botCall(w.calls[mins]) !== truth) break;
    locked = mins;
  }
  return locked;
}

export function predictionWindowFromRow(row: {
  ticker: string;
  close_time: string | null;
  result: string | null;
  calls: Record<string, Partial<Record<keyof CallPoint, number | string | null>>> | null;
}): PredictionWindow {
  const num = (v: number | string | null | undefined) => {
    if (v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const calls: Record<number, CallPoint> = {};
  for (const [k, c] of Object.entries(row.calls ?? {})) {
    const mins = Number(k);
    if (!CALL_MINUTES.includes(mins)) continue;
    calls[mins] = {
      p: num(c.p),
      c: num(c.c),
      bid: num(c.bid),
      ask: num(c.ask),
      spot: num(c.spot),
      strike: num(c.strike),
    };
  }
  return {
    ticker: row.ticker,
    closeTime: row.close_time,
    result: row.result === 'yes' || row.result === 'no' ? row.result : null,
    calls,
  };
}
