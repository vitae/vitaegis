// KALSHIRUST pattern lab: pure maths over the bot's settled trades and the market's own record,
// for the ledger and the analytics on /kalshirust.

import type { Trade, TradeSlot, WindowRow } from './kalshirust';

const QUARTER_MS = 15 * 60_000;
const BTC_WINDOW = 'KXBTC15M';

export type Verdict = 'profitable' | 'losing' | 'unproven';

/** 95% Wilson score interval for a win rate; null without a sample. */
export function wilson(wins: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (n <= 0) return null;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const mid = p + (z * z) / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { low: Math.max(0, (mid - half) / denom), high: Math.min(1, (mid + half) / denom) };
}

export interface EdgeMath {
  settled: number;
  wins: number;
  losses: number;
  winRate: number | null;
  /** Mean profit of a winning trade and mean size of a losing one, both positive, after fees. */
  avgWinCents: number | null;
  avgLossCents: number | null;
  /** The win rate at which those sizes net to zero: loss / (win + loss). */
  breakEvenWinRate: number | null;
  /** Win rate less break-even, as a fraction; positive is a real edge. */
  margin: number | null;
  /** How many average wins one average loss erases. */
  winsPerLoss: number | null;
  /** Mean net result of a settled trade. */
  expectancyCents: number | null;
  netCents: number;
  feesCents: number;
  /** Fees as a share of profit before fees on the winning trades. */
  feeShareOfWins: number | null;
  /** 95% range the true win rate sits in, given the sample. */
  winRateRange: { low: number; high: number } | null;
  verdict: Verdict;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export const isSettled = (t: Trade) => t.result != null && t.pnlCents != null;
const won = (t: Trade) => (t.pnlCents as number) > 0;
const atRisk = (t: Trade) => (t.costCents ?? 0) + (t.feeCents ?? 0);

/** The arithmetic of the bot's edge: are the wins big and frequent enough to pay for the losses? */
export function edgeMath(trades: Trade[]): EdgeMath {
  const settled = trades.filter(isSettled);
  const winners = settled.filter(won);
  const losers = settled.filter((t) => !won(t));
  const n = settled.length;
  const winRate = n ? winners.length / n : null;
  const avgWinCents =
    mean(winners.map((t) => t.pnlCents as number)) ??
    mean(settled.map((t) => t.maxWinCents).filter((v): v is number => v != null));
  const avgLossCents =
    mean(losers.map((t) => -(t.pnlCents as number))) ?? mean(settled.map(atRisk).filter(Boolean));
  const breakEvenWinRate =
    avgWinCents != null && avgLossCents != null && avgWinCents + avgLossCents > 0
      ? avgLossCents / (avgWinCents + avgLossCents)
      : null;
  const netCents = settled.reduce((a, t) => a + (t.pnlCents as number), 0);
  const feesCents = settled.reduce((a, t) => a + (t.feeCents ?? 0), 0);
  const winFees = winners.reduce((a, t) => a + (t.feeCents ?? 0), 0);
  const grossWins = winners.reduce((a, t) => a + (t.pnlCents as number), 0) + winFees;
  const winRateRange = wilson(winners.length, n);
  const verdict: Verdict =
    winRateRange == null || breakEvenWinRate == null
      ? 'unproven'
      : winRateRange.low > breakEvenWinRate
        ? 'profitable'
        : winRateRange.high < breakEvenWinRate
          ? 'losing'
          : 'unproven';
  return {
    settled: n,
    wins: winners.length,
    losses: losers.length,
    winRate,
    avgWinCents,
    avgLossCents,
    breakEvenWinRate,
    margin: winRate != null && breakEvenWinRate != null ? winRate - breakEvenWinRate : null,
    winsPerLoss:
      avgWinCents != null && avgLossCents != null && avgWinCents > 0
        ? avgLossCents / avgWinCents
        : null,
    expectancyCents: n ? netCents / n : null,
    netCents,
    feesCents,
    feeShareOfWins: grossWins > 0 ? winFees / grossWins : null,
    winRateRange,
    verdict,
  };
}

export interface Bucket {
  key: string;
  label: string;
  trades: number;
  wins: number;
  winRate: number | null;
  pnlCents: number;
  perTradeCents: number | null;
  /** Mean all-in cost of a contract as a probability: the win rate this bucket needs. */
  needs: number | null;
}

function bucketize(
  trades: Trade[],
  bands: { key: string; label: string }[],
  pick: (t: Trade) => string | null,
): Bucket[] {
  const settled = trades.filter(isSettled);
  return bands.map(({ key, label }) => {
    const rows = settled.filter((t) => pick(t) === key);
    const wins = rows.filter(won).length;
    const pnlCents = rows.reduce((a, t) => a + (t.pnlCents as number), 0);
    const needs = mean(
      rows.filter((t) => t.count).map((t) => atRisk(t) / (t.count as number) / 100),
    );
    return {
      key,
      label,
      trades: rows.length,
      wins,
      winRate: rows.length ? wins / rows.length : null,
      pnlCents,
      perTradeCents: rows.length ? pnlCents / rows.length : null,
      needs,
    };
  });
}

const band = (edges: number[], labels: string[], v: number | null): string | null => {
  if (v == null) return null;
  const i = edges.findIndex((e) => v < e);
  return labels[i === -1 ? labels.length - 1 : i];
};
const asBands = (labels: string[]) => labels.map((l) => ({ key: l, label: l }));

const PRICE_LABELS = ['under 30¢', '30–49¢', '50–69¢', '70–89¢', '90–94¢', '95–99¢'];
const ENTRY_LABELS = ['0–3 min in', '3–6 min in', '6–9 min in', '9–12 min in', '12–15 min in'];
const GAP_LABELS = ['under 0.10%', '0.10–0.25%', '0.25–0.50%', '0.50–1%', 'over 1%'];
const HOUR_LABELS = ['12–6 am HST', '6 am–12 pm HST', '12–6 pm HST', '6 pm–12 am HST'];
const SLOT_LABELS: Record<TradeSlot, string> = {
  fav: 'Early favourite',
  dip: 'Dip',
  rise: 'Rise, 60–70¢',
  jump: 'BTC jump, 60–70¢',
  chart: 'Chart',
  sharp: 'Sharp rise',
  anytime: 'After 9 minutes',
  last90: 'Last 90 seconds',
  other: 'Other',
};

export interface Breakdowns {
  byPrice: Bucket[];
  byEntry: Bucket[];
  bySide: Bucket[];
  byGap: Bucket[];
  byHour: Bucket[];
  byRule: Bucket[];
}

/** The bot's settled 15-minute BTC trades cut by what it paid, when it entered, which way, how far BTC sat from the strike, time of day and rule. */
export function breakdowns(trades: Trade[]): Breakdowns {
  const own = trades.filter((t) => t.source === 'bot' && t.ticker?.startsWith(BTC_WINDOW));
  return {
    byPrice: bucketize(own, asBands(PRICE_LABELS), (t) =>
      band([30, 50, 70, 90, 95], PRICE_LABELS, t.priceCents),
    ),
    byEntry: bucketize(own, asBands(ENTRY_LABELS), (t) =>
      band([180, 360, 540, 720], ENTRY_LABELS, t.enteredAfterOpenSecs),
    ),
    bySide: bucketize(
      own,
      [
        { key: 'yes', label: 'UP' },
        { key: 'no', label: 'DOWN' },
      ],
      (t) => t.side,
    ),
    byGap: bucketize(own, asBands(GAP_LABELS), (t) =>
      band(
        [0.001, 0.0025, 0.005, 0.01],
        GAP_LABELS,
        t.spot != null && t.strike ? Math.abs(t.spot - t.strike) / t.strike : null,
      ),
    ),
    byHour: bucketize(own, asBands(HOUR_LABELS), (t) =>
      band([6, 12, 18], HOUR_LABELS, (new Date(t.at).getUTCHours() + 14) % 24),
    ),
    byRule: bucketize(
      own,
      (Object.keys(SLOT_LABELS) as TradeSlot[]).map((key) => ({ key, label: SLOT_LABELS[key] })),
      (t) => t.slot,
    ),
  };
}

const PAPER_IDEAS = [
  {
    key: 'paper comeback8',
    label: 'Comeback variant: the same at 8¢+ above the ask (paper only, from Dec 7)',
  },
  {
    key: 'paper comeback',
    label:
      'Comeback: trailing side 10–29¢ the chart rates 10¢+ above its ask, once BTC turns; stake doubled on a strong turn (from Dec 6)',
  },
  {
    key: 'paper hermes',
    label: 'Hermes: the comeback on constants the research agent tunes (paper only, from Dec 7)',
  },
  { key: 'paper favourite at the ask', label: 'Favourite, bought at the ask' },
  { key: 'paper favourite resting bid', label: 'Favourite, resting bid filled' },
  { key: 'paper settlement idea', label: 'Settlement engine, 45 seconds left (retired Dec 6)' },
  { key: 'paper jump', label: 'BTC jump, bought before the quote moved (retired Dec 6)' },
  {
    key: 'paper lead',
    label: 'Leader 55–80¢ with BTC 0.12%+ past the strike (Dec 6 only, retired)',
  },
  {
    key: 'paper early leader with BTC momentum',
    label: 'Early leader 55–80¢, BTC moving its way (retired Dec 6)',
  },
  {
    key: 'paper early leader after a pullback',
    label: 'Early leader 55–80¢, after a pullback (retired Dec 6)',
  },
];

const paperTrades = (trades: Trade[]) =>
  trades.filter((t) => t.source === 'shadow' && t.ticker?.startsWith(BTC_WINDOW));

/** Every comeback entry, paper ("paper comeback | …") or real ("comeback | …", "comeback8 | …"), newest first. */
export function comebackTrades(trades: Trade[]): Trade[] {
  return trades
    .filter((t) => /^(paper )?comeback8? \|/.test(t.note ?? ''))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export interface ComebackRecord {
  trades: number;
  settled: number;
  wins: number;
  pnlCents: number;
  /** What the chart gave the entered sides on average, as a win fraction: the win rate it predicts. */
  expectedWinRate: number | null;
  /** Realized wins over settled trades. */
  winRate: number | null;
  live: number;
}

/** The comeback idea's record: wins, money, and the win rate the chart predicted against the one it got. */
export function comebackRecord(trades: Trade[]): ComebackRecord {
  return recordOf(comebackTrades(trades));
}

/** Every entry of Hermes's rule, paper ("paper hermes | tune <version> | …") or real ("hermes | …"), newest first. */
export function hermesTrades(trades: Trade[]): Trade[] {
  return trades
    .filter((t) => /^(paper )?hermes \|/.test(t.note ?? ''))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** The tune version an entry was placed under, from its note. */
export function hermesTune(t: Trade): string | null {
  return t.note?.match(/\| tune ([\w.-]+)/)?.[1] ?? null;
}

export function hermesRecord(trades: Trade[]): ComebackRecord {
  return recordOf(hermesTrades(trades));
}

export interface HermesTuneRow extends ComebackRecord {
  tune: string;
  lastAt: string;
}

/** Hermes's record split by the tune each entry ran under, the latest tune first. */
export function hermesByTune(trades: Trade[]): HermesTuneRow[] {
  const groups = new Map<string, Trade[]>();
  for (const t of hermesTrades(trades)) {
    const k = hermesTune(t) ?? 'unknown';
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  return [...groups.entries()]
    .map(([tune, list]) => ({ tune, lastAt: list[0].at, ...recordOf(list) }))
    .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
}

function recordOf(all: Trade[]): ComebackRecord {
  const settled = all.filter(isSettled);
  const wins = settled.filter((t) => (t.pnlCents ?? 0) > 0).length;
  const withP = all.filter((t) => t.pWin != null);
  return {
    trades: all.length,
    settled: settled.length,
    wins,
    pnlCents: settled.reduce((s, t) => s + (t.pnlCents ?? 0), 0),
    expectedWinRate: withP.length
      ? withP.reduce((s, t) => s + (t.pWin ?? 0), 0) / withP.length
      : null,
    winRate: settled.length ? wins / settled.length : null,
    live: all.filter((t) => t.live).length,
  };
}

export interface DayTally {
  trades: number;
  wins: number;
  pnlCents: number;
}
export interface DayRow {
  day: string;
  real: DayTally;
  paper: DayTally;
  comeback: DayTally & { expectedWins: number };
}

const tally = (list: Trade[]): DayTally => ({
  trades: list.length,
  wins: list.filter((t) => (t.pnlCents ?? 0) > 0).length,
  pnlCents: list.reduce((s, t) => s + (t.pnlCents ?? 0), 0),
});

/**
 * Settled trades by day, newest day first: the bot's real trades, every paper idea, and the comeback idea
 * on its own with the wins the chart expected. `dayOf` names the day a trade's time falls in.
 */
export function dailyRecord(trades: Trade[], dayOf: (ms: number) => string): DayRow[] {
  const settled = trades.filter((t) => t.ticker?.startsWith(BTC_WINDOW) && isSettled(t));
  const days = new Map<string, Trade[]>();
  for (const t of settled) {
    const key = dayOf(Date.parse(t.at));
    days.set(key, [...(days.get(key) ?? []), t]);
  }
  return [...days.entries()]
    .map(([day, list]) => {
      const comeback = list.filter((t) => /^(paper )?comeback8? \|/.test(t.note ?? ''));
      return {
        day,
        real: tally(list.filter((t) => t.source !== 'shadow')),
        paper: tally(list.filter((t) => t.source === 'shadow')),
        comeback: {
          ...tally(comeback),
          expectedWins: comeback.reduce((s, t) => s + (t.pWin ?? 0), 0),
        },
      };
    })
    .sort((a, b) => {
      const ta = Math.max(...(days.get(a.day) ?? []).map((t) => Date.parse(t.at)));
      const tb = Math.max(...(days.get(b.day) ?? []).map((t) => Date.parse(t.at)));
      return tb - ta;
    });
}

/** The idea a paper trade tested, from the bot's note, or the note's first clause. */
export function paperIdeaLabel(note: string | null): string {
  const idea = PAPER_IDEAS.find((i) => note?.startsWith(i.key));
  return idea ? idea.label.replace(/ \(.*\)$/, '') : (note?.split('|')[0].trim() ?? 'paper trade');
}

/** The bot's paper-only trades on 15-minute BTC windows, by the idea each one tests. Profit is after the taker fee. */
export function paperIdeas(trades: Trade[]): Bucket[] {
  return bucketize(
    paperTrades(trades),
    PAPER_IDEAS,
    (t) => PAPER_IDEAS.find((i) => t.note?.startsWith(i.key))?.key ?? null,
  );
}

/** The paper trades that made the most after fees, best first. */
export function topPaperTrades(trades: Trade[], n = 10): Trade[] {
  return paperTrades(trades)
    .filter(isSettled)
    .sort((a, b) => (b.pnlCents as number) - (a.pnlCents as number))
    .slice(0, n);
}

/** How far BTC sat past the strike in the trade's direction when it was bought, as a fraction of the strike; negative when behind. */
export function leadFraction(t: Trade): number | null {
  if (t.spot == null || !t.strike || !t.side) return null;
  return ((t.spot - t.strike) / t.strike) * (t.side === 'yes' ? 1 : -1);
}

/** The lead the bot's paper idea needs: BTC 0.12% past the strike the trade's way. */
export const LEAD_MIN = 0.0012;
const LEAD_LABELS = [
  'behind the strike',
  '0–0.06% ahead',
  '0.06–0.12% ahead',
  '0.12–0.20% ahead',
  '0.20%+ ahead',
];

/** Paper trades with 5+ minutes left, the first one a window and side, so ideas firing together on one window count once. */
function firstPaperPerSide(trades: Trade[]): Trade[] {
  const first = new Map<string, Trade>();
  for (const t of paperTrades(trades)) {
    if (t.secondsToClose == null || t.secondsToClose < 300) continue;
    const key = `${t.ticker}:${t.side}`;
    const have = first.get(key);
    if (!have || Date.parse(t.at) < Date.parse(have.at)) first.set(key, t);
  }
  return [...first.values()];
}

/** Paper trades by how far BTC led the strike their way at entry: the trait the winners share. */
export function paperByLead(trades: Trade[]): Bucket[] {
  return bucketize(firstPaperPerSide(trades), asBands(LEAD_LABELS), (t) =>
    band([0, 0.0006, LEAD_MIN, 0.002], LEAD_LABELS, leadFraction(t)),
  );
}

export interface LeadRecord {
  trades: number;
  wins: number;
  pnlCents: number;
}

/**
 * The lead setup's paper record: the leader at 55–80¢ with 5+ minutes left, bought with BTC 0.12% or more past the
 * strike its way. Every entry counts, since the bot buys again each minute the setup holds.
 */
export function leadSetupRecord(trades: Trade[]): LeadRecord {
  const rows = paperTrades(trades)
    .filter((t) => t.secondsToClose != null && t.secondsToClose >= 300)
    .filter(isSettled)
    .filter((t) => {
      const lead = leadFraction(t);
      return (
        lead != null &&
        lead >= LEAD_MIN &&
        t.priceCents != null &&
        t.priceCents >= 55 &&
        t.priceCents <= 80
      );
    });
  return {
    trades: rows.length,
    wins: rows.filter(won).length,
    pnlCents: rows.reduce((a, t) => a + (t.pnlCents as number), 0),
  };
}

export interface LedgerRow {
  ticker: string;
  openMs: number;
  closeMs: number;
  strike: number | null;
  settled: number | null;
  outcome: 'UP' | 'DOWN' | null;
  /** Settle against the strike, as a fraction of the strike. */
  move: number | null;
  /** The bot's trades on the window, oldest first. */
  trades: Trade[];
  /** Paper trades on the window (the bot's shadow ideas), oldest first: scored won or lost, never counted as money. */
  paper: Trade[];
  /** Your Account's real trades on the window (the second bot), oldest first. */
  yours?: Trade[];
  /** Settled P&L of the real trades; null with none or while one is pending. */
  pnlCents: number | null;
  open: boolean;
}

/** The quarter-hour a timestamp at or just after a window's close belongs to. */
export const windowCloseMs = (ms: number) => Math.round(ms / QUARTER_MS) * QUARTER_MS;

/** Every 15-minute window, newest first, with the bot's trades and paper trades on it; windows still open come from their trades. */
export function ledgerRows(
  windows: WindowRow[],
  trades: Trade[],
  yours: Trade[] = [],
): LedgerRow[] {
  const byTicker = new Map<string, Trade[]>();
  const yoursByTicker = new Map<string, Trade[]>();
  for (const t of yours) {
    if (!t.ticker?.startsWith(BTC_WINDOW)) continue;
    yoursByTicker.set(t.ticker, [...(yoursByTicker.get(t.ticker) ?? []), t]);
  }
  const paperByTicker = new Map<string, Trade[]>();
  for (const t of trades) {
    if (!t.ticker?.startsWith(BTC_WINDOW)) continue;
    const bucket =
      t.source === 'bot' || t.source === 'manual'
        ? byTicker
        : t.source === 'shadow'
          ? paperByTicker
          : null;
    if (!bucket) continue;
    bucket.set(t.ticker, [...(bucket.get(t.ticker) ?? []), t]);
  }
  const oldestFirst = (ts: Trade[]) => [...ts].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const pnl = (ts: Trade[]) =>
    ts.length === 0 || ts.some((t) => t.pnlCents == null)
      ? null
      : ts.reduce((a, t) => a + (t.pnlCents as number), 0);

  const closed = windows
    .filter((w) => w.ticker.startsWith(BTC_WINDOW))
    .map((w): LedgerRow => {
      const ts = oldestFirst(byTicker.get(w.ticker) ?? []);
      const closeMs = windowCloseMs(Date.parse(w.closedAt));
      return {
        ticker: w.ticker,
        openMs: closeMs - QUARTER_MS,
        closeMs,
        strike: w.strike,
        settled: w.settled,
        outcome: w.outcome == null ? null : w.outcome === 'YES' ? 'UP' : 'DOWN',
        move: w.settled != null && w.strike ? (w.settled - w.strike) / w.strike : null,
        trades: ts,
        paper: oldestFirst(paperByTicker.get(w.ticker) ?? []),
        yours: oldestFirst(yoursByTicker.get(w.ticker) ?? []),
        pnlCents: pnl(ts),
        open: false,
      };
    });
  const seen = new Set(closed.map((r) => r.ticker));
  const open = [...new Set([...byTicker.keys(), ...paperByTicker.keys(), ...yoursByTicker.keys()])]
    .filter((ticker) => !seen.has(ticker))
    .flatMap((ticker): LedgerRow[] => {
      const ts = byTicker.get(ticker) ?? [];
      const ps = paperByTicker.get(ticker) ?? [];
      const ys = yoursByTicker.get(ticker) ?? [];
      const all = [...ts, ...ps, ...ys];
      const closeTime = all.find((t) => t.closeTime)?.closeTime;
      if (!closeTime) return [];
      const closeMs = windowCloseMs(Date.parse(closeTime));
      return [
        {
          ticker,
          openMs: closeMs - QUARTER_MS,
          closeMs,
          strike: all.find((t) => t.strike != null)?.strike ?? null,
          settled: null,
          outcome: null,
          move: null,
          trades: oldestFirst(ts),
          paper: oldestFirst(ps),
          yours: oldestFirst(ys),
          pnlCents: pnl(ts),
          open: all.some((t) => t.result == null),
        },
      ];
    });
  return [...open, ...closed].sort((a, b) => b.closeMs - a.closeMs);
}

/** A window's real-money trades added up: how many, how many settled and won, and their net after fees. */
export interface LiveTally {
  trades: number;
  settled: number;
  wins: number;
  pnlCents: number;
}

export function liveTally(trades: Trade[]): LiveTally {
  const live = trades.filter((t) => t.live);
  const settled = live.filter((t) => t.pnlCents != null);
  return {
    trades: live.length,
    settled: settled.length,
    wins: settled.filter((t) => (t.pnlCents as number) > 0).length,
    pnlCents: settled.reduce((a, t) => a + (t.pnlCents as number), 0),
  };
}

/** How a window's live trades came out together: won or lost by their settled total, open while none has settled, null with no live trade. */
export function liveOutcome(trades: Trade[]): 'won' | 'lost' | 'open' | null {
  const t = liveTally(trades);
  if (t.trades === 0) return null;
  if (t.settled === 0) return 'open';
  return t.pnlCents > 0 ? 'won' : 'lost';
}

/** One cell of the market's record: sides asking a price band with this long left, and how often they won. */
export interface CalibrationCell {
  secsLeft: number;
  priceLo: number;
  n: number;
  avgAskCents: number;
  winPct: number;
  /** Profit per contract from buying at the ask, after the taker fee. */
  evCents: number;
}

export type CellSignal = 'edge' | 'trap' | 'fair' | 'thin';
export const CALIBRATION_MIN_SAMPLE = 60;

/** Whether a cell's result stands clear of chance: two standard errors past break-even on a real sample. */
export function cellSignal(c: CalibrationCell): CellSignal {
  if (c.n < CALIBRATION_MIN_SAMPLE) return 'thin';
  const p = c.winPct / 100;
  const se = 100 * Math.sqrt((p * (1 - p)) / c.n) || 1;
  const z = c.evCents / se;
  return z >= 2 ? 'edge' : z <= -2 ? 'trap' : 'fair';
}

export interface Finding {
  tone: 'good' | 'bad' | 'note';
  text: string;
}

const money = (cents: number) => `$${(Math.abs(cents) / 100).toFixed(2)}`;
const percent = (x: number, digits = 1) => `${(x * 100).toFixed(digits)}%`;

/** Plain-language readings of the numbers above, most important first. */
export function findings(edge: EdgeMath, cuts: Breakdowns, cells: CalibrationCell[]): Finding[] {
  const out: Finding[] = [];
  if (edge.settled === 0) {
    out.push({ tone: 'note', text: 'No settled trades yet, so there is nothing to measure.' });
  } else {
    if (edge.breakEvenWinRate != null && edge.winRate != null) {
      out.push({
        tone: edge.verdict === 'profitable' ? 'good' : edge.verdict === 'losing' ? 'bad' : 'note',
        text: `The bot wins ${percent(edge.winRate)} of the time (${edge.wins} of ${edge.settled}) and needs ${percent(edge.breakEvenWinRate)} to break even at its win and loss sizes.`,
      });
    }
    if (edge.winsPerLoss != null && edge.avgWinCents != null && edge.avgLossCents != null) {
      out.push({
        tone: edge.winsPerLoss > 5 ? 'bad' : 'note',
        text: `An average win is ${money(edge.avgWinCents)} and an average loss is ${money(edge.avgLossCents)}: one loss erases ${edge.winsPerLoss.toFixed(1)} wins.`,
      });
    }
    if (edge.feeShareOfWins != null) {
      out.push({
        tone: edge.feeShareOfWins > 0.25 ? 'bad' : 'note',
        text: `Fees are ${money(edge.feesCents)} so far, ${percent(edge.feeShareOfWins, 0)} of the profit on winning trades. Reported P&L is already after fees.`,
      });
    }
    if (edge.winRateRange && edge.settled < 100) {
      out.push({
        tone: 'note',
        text: `${edge.settled} trades is a small sample: the true win rate could be anywhere from ${percent(edge.winRateRange.low, 0)} to ${percent(edge.winRateRange.high, 0)}.`,
      });
    }
    const all = [...cuts.byPrice, ...cuts.byEntry, ...cuts.byGap, ...cuts.byHour].filter(
      (b) => b.trades >= 5,
    );
    const worst = [...all].sort((a, b) => a.pnlCents - b.pnlCents)[0];
    const best = [...all].sort((a, b) => b.pnlCents - a.pnlCents)[0];
    if (worst && worst.pnlCents < 0) {
      out.push({
        tone: 'bad',
        text: `Weakest pocket: ${worst.label}, ${worst.wins} of ${worst.trades} won for −${money(worst.pnlCents)}.`,
      });
    }
    if (best && best.pnlCents > 0 && best !== worst) {
      out.push({
        tone: 'good',
        text: `Strongest pocket: ${best.label}, ${best.wins} of ${best.trades} won for +${money(best.pnlCents)}.`,
      });
    }
  }
  const real = cells.filter((c) => c.n >= CALIBRATION_MIN_SAMPLE);
  if (real.length) {
    const total = real.reduce((a, c) => a + c.n, 0);
    const ev = real.reduce((a, c) => a + c.evCents * c.n, 0) / total;
    out.push({
      tone: ev > 0 ? 'good' : 'note',
      text: `Across the market's own record, buying at the ask returns ${ev >= 0 ? '+' : '−'}${Math.abs(ev).toFixed(1)}¢ a contract after fees on average: prices already match how often each side wins.`,
    });
    const favourites = real.filter((c) => c.priceLo >= 90 && c.secsLeft >= 480);
    const fn = favourites.reduce((a, c) => a + c.n, 0);
    if (fn) {
      const win = favourites.reduce((a, c) => a + c.winPct * c.n, 0) / fn;
      const ask = favourites.reduce((a, c) => a + c.avgAskCents * c.n, 0) / fn;
      out.push({
        tone: win > ask + 1 ? 'good' : 'bad',
        text: `A favourite asking 90¢ or more with 8+ minutes left won ${win.toFixed(1)}% of ${fn} times at an average ${ask.toFixed(1)}¢: about 1 in ${Math.round(100 / Math.max(0.1, 100 - win))} reverses, which is what the price already charges for.`,
      });
    }
    const edges = real.filter((c) => cellSignal(c) === 'edge');
    out.push(
      edges.length
        ? {
            tone: 'good',
            text: `${edges.length} cell${edges.length === 1 ? '' : 's'} of the grid beat the ask by two standard errors. Treat each as a lead to re-test on new data, not a rule: with ${real.length} cells, one or two clear that bar by chance.`,
          }
        : {
            tone: 'note',
            text: 'No price and time pocket beats the ask by two standard errors, so no entry rule here is proven to pay.',
          },
    );
  }
  return out;
}
