/** Paper combo (parlay) bets on Kalshi's 15-minute crypto and metals markets, shaped for the Combos section of
 * /kalshirust. The bot (kalshiRUST/src/combo.rs) writes one row per combo per window to kalshirust_combos: the legs
 * it picked (each market's favourite 2 minutes before the close), the price a real quote gave (or the legs' asks
 * multiplied when no maker quoted), and once every leg settles, each leg's result. No combo order is ever placed. */

export type ComboRule = 'btc_eth' | 'top10' | 'max' | 'all';

export const COMBO_RULES: { rule: ComboRule; label: string; about: string }[] = [
  { rule: 'btc_eth', label: 'BTC + ETH', about: 'Bitcoin and Ethereum, each on its favourite side' },
  { rule: 'top10', label: 'All 10', about: 'The first ten open markets: BTC ETH SOL XRP DOGE BNB HYPE ZEC NEAR, then gold' },
  { rule: 'max', label: 'Max we can call', about: 'Every market whose favourite trades at 90¢ or more' },
  { rule: 'all', label: 'Every market', about: 'Every open 15-minute crypto and metals market' },
];

export interface ComboLeg {
  name: string;
  ticker: string;
  side: 'yes' | 'no';
  /** The favourite's mid when picked, read as its chance. */
  p: number;
  ask: number;
  strike: number | null;
  result: 'yes' | 'no' | null;
  settle: number | null;
  /** True when the leg landed, false when it missed, null while it is owed a result. */
  hit: boolean | null;
}

export interface ComboRow {
  id: string;
  ts: string;
  close_ts: string;
  rule: string;
  secs_left: number | null;
  legs: unknown;
  leg_results: unknown;
  n_legs: number | null;
  wanted_legs: number | null;
  quotes: number | null;
  quoted_ask: number | null;
  legs_ask: number | null;
  legs_mid: number | null;
  price: number;
  priced_by: string | null;
  stake: number | null;
  contracts: number;
  fee: number | null;
  note: string | null;
  won: boolean | null;
  pnl: number | null;
}

export interface ComboBet {
  id: string;
  rule: string;
  placedAt: string;
  closeAt: string;
  secsLeft: number | null;
  legs: ComboLeg[];
  /** Markets that were wanted but could not join the combo, with the reason. */
  dropped: string[];
  wanted: number;
  price: number;
  pricedBy: 'quote' | 'legs';
  quotes: number;
  /** The legs' chances multiplied: how often the combo should land if every price is right. */
  chance: number | null;
  stake: number;
  fee: number;
  /** Profit if every leg lands, after the stake and fee. */
  ifWins: number;
  won: boolean | null;
  pnl: number | null;
  missed: string[];
}

export interface RuleRecord {
  rule: string;
  bets: number;
  settled: number;
  won: number;
  pnl: number;
  staked: number;
  avgLegs: number | null;
  avgPrice: number | null;
  avgChance: number | null;
  quoted: number;
}

export interface MarketRecord {
  name: string;
  picks: number;
  settled: number;
  right: number;
  avgChance: number | null;
}

export interface ComboBoard {
  bets: ComboBet[];
  rules: RuleRecord[];
  markets: MarketRecord[];
  windows: number;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number.parseFloat(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
const side = (v: unknown): 'yes' | 'no' | null => (v === 'yes' || v === 'no' ? v : null);
const arr = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];

/** The legs of a row with each one's result joined in by ticker. */
export function legsOf(row: Pick<ComboRow, 'legs' | 'leg_results'>): ComboLeg[] {
  const results = new Map(arr(row.leg_results).map((r) => [String(r.ticker), r]));
  return arr(row.legs).flatMap((l): ComboLeg[] => {
    const s = side(l.side);
    const ticker = typeof l.ticker === 'string' ? l.ticker : null;
    if (!s || !ticker) return [];
    const r = results.get(ticker);
    const result = side(r?.result);
    return [
      {
        name: typeof l.name === 'string' ? l.name : ticker,
        ticker,
        side: s,
        p: num(l.p) ?? 0,
        ask: num(l.ask) ?? 0,
        strike: num(l.strike),
        result,
        settle: num(r?.settle),
        hit: result ? result === s : null,
      },
    ];
  });
}

/** The reasons in the bot's note for markets that were left out of the combo. */
export function droppedOf(note: string | null): string[] {
  if (!note) return [];
  return note
    .split(';')
    .map((s) => s.trim())
    .filter((s) => / not in | takes YES only| over the \d+-leg limit/.test(s));
}

export function betOf(row: ComboRow): ComboBet {
  const legs = legsOf(row);
  const stake = num(row.stake) ?? 5;
  const fee = num(row.fee) ?? 0;
  const contracts = num(row.contracts) ?? 0;
  const price = num(row.price) ?? 0;
  const cost = contracts * price + fee;
  return {
    id: row.id,
    rule: row.rule,
    placedAt: row.ts,
    closeAt: row.close_ts,
    secsLeft: row.secs_left,
    legs,
    dropped: droppedOf(row.note),
    wanted: row.wanted_legs ?? legs.length,
    price,
    pricedBy: row.priced_by === 'quote' ? 'quote' : 'legs',
    quotes: row.quotes ?? 0,
    chance: num(row.legs_mid),
    stake,
    fee,
    ifWins: Math.round((contracts - cost) * 100) / 100,
    won: row.won,
    pnl: num(row.pnl),
    missed: legs.filter((l) => l.hit === false).map((l) => l.name),
  };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Every combo bet newest first, each combo type's record, and how often each market's favourite was right. */
export function comboBoard(rows: ComboRow[]): ComboBoard {
  const bets = rows.map(betOf).sort((a, b) => Date.parse(b.placedAt) - Date.parse(a.placedAt) || a.rule.localeCompare(b.rule));
  const order = new Map(COMBO_RULES.map((r, i) => [r.rule as string, i]));
  const ruleNames = [...new Set(bets.map((b) => b.rule))].sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99));
  const rules = ruleNames.map((rule): RuleRecord => {
    const mine = bets.filter((b) => b.rule === rule);
    const done = mine.filter((b) => b.won != null);
    return {
      rule,
      bets: mine.length,
      settled: done.length,
      won: done.filter((b) => b.won).length,
      pnl: Math.round(done.reduce((a, b) => a + (b.pnl ?? 0), 0) * 100) / 100,
      staked: done.reduce((a, b) => a + b.stake, 0),
      avgLegs: mean(mine.map((b) => b.legs.length)),
      avgPrice: mean(mine.map((b) => b.price)),
      avgChance: mean(mine.flatMap((b) => (b.chance == null ? [] : [b.chance]))),
      quoted: mine.filter((b) => b.pricedBy === 'quote').length,
    };
  });
  // A market's pick is counted once per window: the "every market" combo holds every pick of its window.
  const perWindow = new Map<string, ComboLeg>();
  for (const b of bets) for (const l of b.legs) if (!perWindow.has(l.ticker) || l.hit != null) perWindow.set(l.ticker, l);
  const byName = new Map<string, ComboLeg[]>();
  for (const l of perWindow.values()) byName.set(l.name, [...(byName.get(l.name) ?? []), l]);
  const markets = [...byName.entries()]
    .map(([name, ls]): MarketRecord => {
      const done = ls.filter((l) => l.hit != null);
      return {
        name,
        picks: ls.length,
        settled: done.length,
        right: done.filter((l) => l.hit).length,
        avgChance: mean(done.map((l) => l.p)),
      };
    })
    .sort((a, b) => (b.settled ? b.right / b.settled : 0) - (a.settled ? a.right / a.settled : 0) || b.settled - a.settled);
  return { bets, rules, markets, windows: new Set(bets.map((b) => b.closeAt)).size };
}
