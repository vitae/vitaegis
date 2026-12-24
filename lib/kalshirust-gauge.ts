/** Win gauge for the KalshiRUST HUD: the bot's sigma score, volatility state and measured win chance for the open window,
 * and one scored row per past window. Describes the market; no rule or stake reads it. */

export type VolState = 'calm' | 'normal' | 'choppy';

export interface GaugeReading {
  ticker: string;
  secs_left: number;
  side: 'yes' | 'no';
  gate: number;
  zone: 'trade' | 'skip';
  win_chance: number;
  mult: number;
  vol_ratio: number;
  vol_state: VolState;
  vol_1h_usd: number;
  crosses: number;
  streak: number;
  streak_zone: boolean;
}

export interface GaugeNow extends GaugeReading {
  sigma: number;
}

export interface WindowScoreRow extends GaugeReading {
  close_time: string;
  strike: number | null;
  sigma_peak: number;
}

export interface GaugeBet {
  ticker: string;
  account: 'live' | 'paper';
  won: boolean;
}

export interface Tally {
  wins: number;
  losses: number;
}

export interface WindowScore extends WindowScoreRow {
  /** Whether the side that led at the peak won; null until the next window's strike is known. */
  leaderWon: boolean | null;
  live: Tally;
  paper: Tally;
}

export interface GaugeRecordRow {
  label: string;
  windows: number;
  leaderWins: number;
  leaderSettled: number;
  bets: Tally;
}

const WINDOW_MS = 900_000;

/** Rows oldest first. A window's result is the next window's strike against its own (Kalshi opens each window at the last close). */
export function scoreWindows(rows: WindowScoreRow[], bets: GaugeBet[]): WindowScore[] {
  const byTicker = new Map<string, { live: Tally; paper: Tally }>();
  for (const b of bets) {
    const t = byTicker.get(b.ticker) ?? {
      live: { wins: 0, losses: 0 },
      paper: { wins: 0, losses: 0 },
    };
    t[b.account][b.won ? 'wins' : 'losses'] += 1;
    byTicker.set(b.ticker, t);
  }
  return rows.map((r, i) => {
    const next = rows[i + 1];
    const adjacent = next && Date.parse(next.close_time) - Date.parse(r.close_time) === WINDOW_MS;
    const closedUp =
      adjacent && r.strike != null && next.strike != null ? next.strike >= r.strike : null;
    const tally = byTicker.get(r.ticker);
    return {
      ...r,
      leaderWon: closedUp == null ? null : closedUp === (r.side === 'yes'),
      live: tally?.live ?? { wins: 0, losses: 0 },
      paper: tally?.paper ?? { wins: 0, losses: 0 },
    };
  });
}

/** The hour's volatility now against the average of the scored windows, or null on fewer than 8 windows. */
export function volVsAverage(
  now: number | null | undefined,
  rows: WindowScoreRow[],
): number | null {
  const v = rows.map((r) => r.vol_1h_usd).filter((x) => x > 0);
  if (now == null || now <= 0 || v.length < 8) return null;
  return now / (v.reduce((a, b) => a + b, 0) / v.length);
}

/** How the leading side and the bot's bets did by label, so the labels can be checked against results. */
export function gaugeRecord(windows: WindowScore[]): GaugeRecordRow[] {
  const groups: [string, (w: WindowScore) => boolean][] = [
    ['Win-streak zone', (w) => w.streak_zone],
    ['Calm', (w) => w.vol_state === 'calm'],
    ['Normal', (w) => w.vol_state === 'normal'],
    ['Choppy', (w) => w.vol_state === 'choppy'],
    ['Reached the trade line', (w) => w.zone === 'trade'],
    ['Stayed under it', (w) => w.zone === 'skip'],
  ];
  return groups.map(([label, pick]) => {
    const g = windows.filter(pick);
    const settled = g.filter((w) => w.leaderWon != null);
    return {
      label,
      windows: g.length,
      leaderWins: settled.filter((w) => w.leaderWon).length,
      leaderSettled: settled.length,
      bets: {
        wins: g.reduce((n, w) => n + w.live.wins + w.paper.wins, 0),
        losses: g.reduce((n, w) => n + w.live.losses + w.paper.losses, 0),
      },
    };
  });
}

/** Needle angle in degrees for a win chance: 50% points left (-90), 100% right (+90). */
export function needleAngle(winChance: number): number {
  const p = Math.min(1, Math.max(0.5, winChance));
  return (p - 0.75) * 360;
}
