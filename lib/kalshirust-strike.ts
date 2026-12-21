/**
 * Pre-listing strike projection for Kalshi's 15-minute BTC markets.
 *
 * A window's strike is the 60-second average of the index over the minute before it opens (sixty
 * prints ending one second before the boundary), which is also what settles the window before it.
 * Kalshi's feed hides this: in that minute each published print is already "the average if the
 * price held here", so the last one equals the strike and an average of them does not. Up to the
 * final minute the projection is the live index estimate plus a random-walk band for the seconds
 * left; inside it the bot decodes the prints and pushes its own projection (settle.rs).
 */

export interface Print {
  t: number;
  p: number;
}

export interface StrikeProjection {
  boundaryMs: number;
  mid: number;
  sigma: number;
  lo: number;
  hi: number;
  secsLeft: number;
}

/** Half-width of the shown band in sigmas: 90% two-sided. */
export const STRIKE_Z = 1.645;
/** Dollars of error that never shrink: feed lag and Coinbase-to-index basis at the boundary. */
export const STRIKE_FLOOR = 1.5;
const MIN_VOL = 0.05;

/** Root-mean-square of the index's one-second moves, scaled to dollars per square-root second. */
export function indexVolPerSec(prints: Print[], count = 120): number | null {
  const rows = prints.slice(-count);
  let sum = 0;
  let n = 0;
  for (let i = 1; i < rows.length; i++) {
    const dt = (rows[i].t - rows[i - 1].t) / 1000;
    if (dt <= 0 || dt > 5) continue;
    const move = (rows[i].p - rows[i - 1].p) / Math.sqrt(dt);
    sum += move * move;
    n++;
  }
  return n >= 10 ? Math.max(MIN_VOL, Math.sqrt(sum / n)) : null;
}

/**
 * The strike expected at `boundaryMs`: `anchor` is the live index estimate (last official print
 * carried forward by Coinbase's moves since). The error grows with the square root of the time
 * left and never falls below the feed floor. Rounded to cents, as Kalshi posts it.
 */
export function projectStrike(input: {
  anchor: number | null;
  volPerSec: number | null;
  boundaryMs: number;
  nowMs: number;
}): StrikeProjection | null {
  const { anchor, volPerSec, boundaryMs, nowMs } = input;
  if (anchor == null || !(anchor > 0) || volPerSec == null) return null;
  const secsLeft = Math.max(0, (boundaryMs - nowMs) / 1000);
  const sigma = Math.sqrt(volPerSec * volPerSec * secsLeft + STRIKE_FLOOR * STRIKE_FLOOR);
  const mid = Math.round(anchor * 100) / 100;
  const half = STRIKE_Z * sigma;
  return { boundaryMs, mid, sigma, lo: mid - half, hi: mid + half, secsLeft };
}

/** The bot's pushed projection, in the shape the chart draws. */
export function botProjection(
  bot: { strike: number; sd: number | null },
  boundaryMs: number,
  nowMs: number,
): StrikeProjection {
  const sigma = bot.sd ?? STRIKE_FLOOR;
  const half = STRIKE_Z * sigma;
  const secsLeft = Math.max(0, (boundaryMs - nowMs) / 1000);
  return {
    boundaryMs,
    mid: bot.strike,
    sigma,
    lo: bot.strike - half,
    hi: bot.strike + half,
    secsLeft,
  };
}

export interface StrikeForecastRow {
  projected: number;
  official: number;
  sigma: number | null;
}

/** How the projections did: mean miss, mean absolute miss, and how often the official fell in the band. */
export function strikeSummary(rows: StrikeForecastRow[]) {
  if (rows.length === 0) return null;
  let bias = 0;
  let abs = 0;
  let inBand = 0;
  let banded = 0;
  for (const r of rows) {
    const err = r.projected - r.official;
    bias += err;
    abs += Math.abs(err);
    if (r.sigma != null && r.sigma > 0) {
      banded++;
      if (Math.abs(err) <= STRIKE_Z * r.sigma) inBand++;
    }
  }
  return {
    n: rows.length,
    bias: bias / rows.length,
    meanAbs: abs / rows.length,
    coverage: banded ? inBand / banded : null,
  };
}
