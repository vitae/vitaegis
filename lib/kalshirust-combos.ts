/** Paper combo (parlay) bets on Kalshi's 15-minute crypto and metals markets, shaped for the Combos section of
 * /kalshirust. The bot (kalshiRUST/src/combo.rs) writes one row per combo per window to kalshirust_combos: the legs
 * it picked (each market's favourite 2 minutes before the close), the price a real quote gave (or the legs' asks
 * multiplied when no maker quoted), and once every leg settles, each leg's result. No combo order is ever placed. */

export type ComboRule =
  | 'btc_eth_metals'
  | 'big3'
  | 'big5'
  | 'big4'
  | 'alt7'
  | 'alt8'
  | 'btc_eth'
  | 'gold_silver'
  | 'eth_doge_bnb'
  | 'btc_gold'
  | 'btc_eth_gold'
  | 'best8_mixed'
  | 'max'
  | 'top10'
  | 'all'
  | 'metals_oil'
  | 'best8_crypto';

/** Combos bet with real money (COMBO_LIVE_RULES in combo.rs). */
export const LIVE_RULES = new Set<string>(['big5', 'btc_eth', 'btc_gold', 'btc_eth_gold', 'max']);

export const COMBO_RULES: { rule: ComboRule; label: string; about: string }[] = [
  { rule: 'big5', label: 'BTC ETH SOL XRP DOGE', about: 'The five most traded coins, $1 real money' },
  { rule: 'big3', label: 'BTC SOL XRP', about: 'BTC, SOL and XRP' },
  { rule: 'btc_eth_metals', label: 'BTC ETH Gold Silver Platinum', about: 'Bitcoin, Ethereum and the three metals, when the metals are trading' },
  { rule: 'big4', label: 'ETH SOL XRP DOGE', about: 'The same coins without BTC' },
  { rule: 'best8_mixed', label: 'Best 8', about: 'The 8 markets called right most often over 7 days, no BTC, oil or copper' },
  { rule: 'alt7', label: '7 coins', about: 'ETH SOL XRP DOGE BNB HYPE ZEC' },
  { rule: 'alt8', label: '7 coins + 1', about: 'The 7 coins plus the market called right most often that is not BTC or oil' },
  { rule: 'btc_eth', label: 'ETH + BTC', about: 'Ethereum and Bitcoin, each on its favourite side' },
  { rule: 'gold_silver', label: 'Gold + Silver', about: 'Gold and silver, when both are trading' },
  { rule: 'eth_doge_bnb', label: 'ETH + DOGE + BNB', about: 'Ethereum, Dogecoin and BNB' },
  { rule: 'btc_gold', label: 'BTC + Gold', about: 'Bitcoin and gold, when gold is trading' },
  { rule: 'btc_eth_gold', label: 'BTC + ETH + Gold', about: 'Bitcoin, Ethereum and gold, when gold is trading' },
  { rule: 'max', label: 'Max we can call', about: 'Every market whose favourite trades at 90¢ or more (no oil)' },
  { rule: 'top10', label: 'All 10 (retired)', about: 'The first ten open markets; retired Dec 14' },
  { rule: 'all', label: 'Every market (retired)', about: 'Every open market; retired Dec 14' },
  { rule: 'metals_oil', label: 'Gold + Silver + Oil (retired)', about: 'Retired Dec 14: oil is tracked on its own' },
  { rule: 'best8_crypto', label: 'Best 8 crypto (retired)', about: 'Retired Dec 14 for the 7-coin combos' },
];

/** Markets the bot counts as commodities; the rest are crypto. Matches COMMODITIES in combo.rs. */
export const COMMODITIES = new Set(['GOLD', 'SILVER', 'COPPER', 'PLATINUM', 'BRENT', 'WTI', 'OIL', 'NATGAS']);
const OIL = ['BRENT', 'WTI', 'OIL'];
const OWNER_ORDER = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE', 'ZEC', 'NEAR', 'GOLD', 'SILVER', 'COPPER', 'PLATINUM'];
export const BEST_N = 8;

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
  live?: boolean | null;
  live_status?: string | null;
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
  /** The legs' chance x payout minus cost. */
  expected: number | null;
  won: boolean | null;
  pnl: number | null;
  missed: string[];
  /** Real money: a maker's quote was accepted and filled. */
  live: boolean;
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
  /** Sum over every bet of the legs' chance x payout minus cost: what the prices say we should make. */
  expected: number;
  /** Sum of what every bet pays if it wins. */
  ifAllWin: number;
  live: number;
}

export interface MarketRecord {
  name: string;
  picks: number;
  settled: number;
  right: number;
  avgChance: number | null;
  commodity?: boolean;
  /** Smoothed right rate, (right + 1) / (windows + 2): the bot ranks markets by it. */
  score?: number;
  inBestCrypto?: boolean;
  inBestMixed?: boolean;
}

/** One market's pick in one window, from kalshirust_combo_picks. */
export interface PickRow {
  close_ts: string;
  name: string;
  side: string;
  p: number | null;
  commodity: boolean | null;
  hit: boolean | null;
}

/** A combo replayed over every past window: how often all its legs would have landed. */
export interface ReplayRecord {
  rule: string;
  windows: number;
  allRight: number;
  avgLegs: number | null;
  /** The legs' chances multiplied, averaged: what the prices said. */
  avgChance: number | null;
  /** The leg that missed most often in this combo. */
  worst: { name: string; misses: number } | null;
}

export interface ComboBoard {
  bets: ComboBet[];
  rules: RuleRecord[];
  markets: MarketRecord[];
  windows: number;
  replay?: ReplayRecord[];
  replayWindows?: number;
  oil?: MovesWith[];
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
  const stake = num(row.stake) ?? 1;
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
    expected: num(row.legs_mid) == null ? null : Math.round(((num(row.legs_mid) ?? 0) * contracts - cost) * 100) / 100,
    won: row.won,
    pnl: num(row.pnl),
    missed: legs.filter((l) => l.hit === false).map((l) => l.name),
    live: row.live === true,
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
      expected: Math.round(mine.reduce((a, b) => a + (b.expected ?? 0), 0) * 100) / 100,
      ifAllWin: Math.round(mine.reduce((a, b) => a + b.ifWins, 0) * 100) / 100,
      live: mine.filter((b) => b.live).length,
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

/** Each market's 7-day record from the picks table, ranked the way the bot ranks them, with the best-8 lists marked. */
export function marketsFromPicks(picks: PickRow[]): MarketRecord[] {
  const byName = new Map<string, PickRow[]>();
  for (const p of picks) byName.set(p.name, [...(byName.get(p.name) ?? []), p]);
  const out = [...byName.entries()].map(([name, ps]): MarketRecord => {
    const done = ps.filter((p) => p.hit != null);
    const right = done.filter((p) => p.hit).length;
    return {
      name,
      picks: ps.length,
      settled: done.length,
      right,
      avgChance: mean(done.flatMap((p) => (p.p == null ? [] : [p.p]))),
      commodity: COMMODITIES.has(name) || ps.some((p) => p.commodity),
      score: (right + 1) / (done.length + 2),
    };
  });
  const rank = (n: string) => (OWNER_ORDER.indexOf(n) < 0 ? 99 : OWNER_ORDER.indexOf(n));
  out.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || rank(a.name) - rank(b.name));
  const crypto = new Set(out.filter((m) => !m.commodity).slice(0, BEST_N).map((m) => m.name));
  const mixed = new Set(out.filter((m) => m.name !== 'BTC' && !OIL.includes(m.name) && !NEVER_IN_COMBOS.has(m.name)).slice(0, BEST_N).map((m) => m.name));
  return out.map((m) => ({ ...m, inBestCrypto: crypto.has(m.name), inBestMixed: mixed.has(m.name) }));
}

const ALT7 = ['ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE', 'ZEC'];

/** The legs each combo would take from one window's picks, the same way the bot builds them (combo.rs). */
/** Markets kept out of every combo (combo.rs NEVER_IN_COMBOS); their picks are still tracked. */
export const NEVER_IN_COMBOS = new Set(['COPPER']);

export function combosOf(all: PickRow[], order: string[], maxP = 0.9): [string, PickRow[]][] {
  const window = all.filter((p) => !NEVER_IN_COMBOS.has(p.name));
  const by = (n: string) => window.find((p) => p.name === n);
  const named = (ns: string[]) => {
    const ps = ns.map(by);
    return ps.every(Boolean) ? (ps as PickRow[]) : null;
  };
  const pos = (n: string) => (order.indexOf(n) < 0 ? 99 : order.indexOf(n));
  const ranked = [...window].sort((a, b) => pos(a.name) - pos(b.name));
  const noOil = (p: PickRow) => !OIL.includes(p.name);
  const out: [string, PickRow[]][] = [];
  const big3 = named(['BTC', 'SOL', 'XRP']);
  if (big3) out.push(['big3', big3]);
  const big5 = named(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE']);
  if (big5) out.push(['big5', big5]);
  const alt = named(ALT7);
  if (alt) {
    out.push(['alt7', alt]);
    const eighth = ranked.find((p) => p.name !== 'BTC' && noOil(p) && !ALT7.includes(p.name));
    out.push(['alt8', eighth ? [...alt, eighth] : alt]);
  }
  for (const [rule, names] of [
    ['big4', ['ETH', 'SOL', 'XRP', 'DOGE']],
    ['btc_eth_metals', ['BTC', 'ETH', 'GOLD', 'SILVER', 'PLATINUM']],
    ['btc_eth', ['ETH', 'BTC']],
    ['gold_silver', ['GOLD', 'SILVER']],
    ['eth_doge_bnb', ['ETH', 'DOGE', 'BNB']],
    ['btc_gold', ['BTC', 'GOLD']],
    ['btc_eth_gold', ['BTC', 'ETH', 'GOLD']],
  ] as const) {
    const c = named([...names]);
    if (c) out.push([rule, c]);
  }
  const mixed = ranked.filter((p) => noOil(p) && p.name !== 'BTC').slice(0, BEST_N);
  if (mixed.length >= 2) out.push(['best8_mixed', mixed]);
  const own = (n: string) => (OWNER_ORDER.indexOf(n) < 0 ? 99 : OWNER_ORDER.indexOf(n));
  const max = [...window].sort((a, b) => own(a.name) - own(b.name)).filter((p) => noOil(p) && (p.p ?? 0) >= maxP);
  if (max.length >= 2) out.push(['max', max]);
  return out;
}

/** How often each market's result (UP or DOWN) matched another's in the same window: 50% = unrelated, 100% = always
 * together, 0% = always opposite. Rows for `focus` (oil first), against every other market. */
export interface MovesWith {
  name: string;
  other: string;
  windows: number;
  same: number;
}

export function movesWith(picks: PickRow[], focus: string[]): MovesWith[] {
  const up = new Map<string, Map<string, boolean>>();
  for (const p of picks) {
    if (p.hit == null) continue;
    const went = (p.side === 'yes') === p.hit;
    const w = up.get(p.close_ts) ?? new Map<string, boolean>();
    w.set(p.name, went);
    up.set(p.close_ts, w);
  }
  const names = [...new Set(picks.map((p) => p.name))];
  const out: MovesWith[] = [];
  for (const f of focus) {
    if (!names.includes(f)) continue;
    for (const o of names) {
      if (o === f) continue;
      let windows = 0;
      let same = 0;
      for (const w of up.values()) {
        const a = w.get(f);
        const b = w.get(o);
        if (a == null || b == null) continue;
        windows += 1;
        if (a === b) same += 1;
      }
      if (windows) out.push({ name: f, other: o, windows, same });
    }
  }
  return out.sort((a, b) => Math.abs(b.same / b.windows - 0.5) - Math.abs(a.same / a.windows - 0.5));
}

/** Every combo replayed over past windows with settled picks, using today's ranking for the best-8 lists. */
export function replayCombos(picks: PickRow[], markets: MarketRecord[]): { replay: ReplayRecord[]; windows: number } {
  const order = markets.map((m) => m.name);
  const byWindow = new Map<string, PickRow[]>();
  for (const p of picks) if (p.hit != null) byWindow.set(p.close_ts, [...(byWindow.get(p.close_ts) ?? []), p]);
  const acc = new Map<string, { windows: number; allRight: number; legs: number[]; chance: number[]; misses: Map<string, number> }>();
  for (const w of byWindow.values()) {
    for (const [rule, legs] of combosOf(w, order)) {
      const a = acc.get(rule) ?? { windows: 0, allRight: 0, legs: [], chance: [], misses: new Map<string, number>() };
      a.windows += 1;
      if (legs.every((l) => l.hit)) a.allRight += 1;
      a.legs.push(legs.length);
      a.chance.push(legs.reduce((x, l) => x * (l.p ?? 0), 1));
      for (const l of legs) if (l.hit === false) a.misses.set(l.name, (a.misses.get(l.name) ?? 0) + 1);
      acc.set(rule, a);
    }
  }
  const ruleOrder = new Map(COMBO_RULES.map((r, i) => [r.rule as string, i]));
  const replay = [...acc.entries()]
    .map(([rule, a]): ReplayRecord => {
      const worst = [...a.misses.entries()].sort((x, y) => y[1] - x[1])[0];
      return {
        rule,
        windows: a.windows,
        allRight: a.allRight,
        avgLegs: mean(a.legs),
        avgChance: mean(a.chance),
        worst: worst ? { name: worst[0], misses: worst[1] } : null,
      };
    })
    .sort((a, b) => (ruleOrder.get(a.rule) ?? 99) - (ruleOrder.get(b.rule) ?? 99));
  return { replay, windows: byWindow.size };
}
