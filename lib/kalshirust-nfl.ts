// NFL picks for /kalshirust: every open Kalshi NFL leg for games that haven't kicked off, rated by a stats chance
// (players: this season's nflverse game logs; game lines: the sportsbook line nflverse records), and combos built
// from the legs whose stats chance beats Kalshi's price. Picks only: nothing here places an order.

export type StatKey = 'receiving_yards' | 'rushing_yards' | 'passing_yards' | 'receptions' | 'tds' | 'passing_tds';

export const PROP_SERIES: Record<string, { stat: StatKey; label: string }> = {
  KXNFLRECYDS: { stat: 'receiving_yards', label: 'receiving yards' },
  KXNFLRSHYDS: { stat: 'rushing_yards', label: 'rushing yards' },
  KXNFLPASSYDS: { stat: 'passing_yards', label: 'passing yards' },
  KXNFLREC: { stat: 'receptions', label: 'receptions' },
  KXNFLTD: { stat: 'tds', label: 'touchdowns' },
  KXNFLPASSTDS: { stat: 'passing_tds', label: 'passing touchdowns' },
};
export const GAME_SERIES = ['KXNFLGAME', 'KXNFLSPREAD', 'KXNFLTOTAL'] as const;

/** Season backtest of the player model (weeks 1-14 of 2026, 25,532 leg-games): after recalibration, legs it rated
 *  80-90% landed 84%, but legs rated 90%+ landed only 85%, so no player leg is ever rated above 90%. */
export const MODEL = { recency: 0.85, calA: 0.85, calB: -0.3, maxPlayer: 0.9, maxTd: 0.85, marginSd: 13.5, totalSd: 13 };
export const MIN_GAMES = 4;
export const COMBO_MIN_EDGE = 0.03;
export const COMBO_MIN_CHANCE = 0.6;
export const MAX_COMBO_LEGS = 12;

const KALSHI_TEAM: Record<string, string> = { JAX: 'JAC', LA: 'LAR' };
export const kalshiTeam = (nflverse: string) => KALSHI_TEAM[nflverse] ?? nflverse;

export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    out.push(row);
  }
  return out;
}

function records(text: string): Record<string, string>[] {
  const [head, ...rows] = parseCsv(text);
  if (!head) return [];
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const num = (s: string | undefined) => {
  const n = Number(s);
  return s === undefined || s === '' || !Number.isFinite(n) ? 0 : n;
};
const numOrNull = (s: string | undefined) => (s === undefined || s === '' || !Number.isFinite(Number(s)) ? null : Number(s));

export const normName = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[.'’]/g, '')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '')
    .replace(/[^a-z]+/g, ' ')
    .trim();

export type PlayerGame = { week: number; team: string; v: Record<StatKey, number> };
export type Player = { name: string; team: string; position: string; games: PlayerGame[] };
export type PlayerIndex = Map<string, Player[]>;

export function buildPlayerIndex(csv: string, season: number): PlayerIndex {
  const byId = new Map<string, Player>();
  for (const r of records(csv)) {
    if (num(r.season) !== season || r.season_type !== 'REG' || !r.player_id) continue;
    let p = byId.get(r.player_id);
    if (!p) {
      p = { name: r.player_display_name || r.player_name, team: r.team, position: r.position, games: [] };
      byId.set(r.player_id, p);
    }
    const week = num(r.week);
    p.games.push({
      week,
      team: r.team,
      v: {
        receiving_yards: num(r.receiving_yards),
        rushing_yards: num(r.rushing_yards),
        passing_yards: num(r.passing_yards),
        receptions: num(r.receptions),
        tds: num(r.rushing_tds) + num(r.receiving_tds),
        passing_tds: num(r.passing_tds),
      },
    });
  }
  const index: PlayerIndex = new Map();
  for (const p of byId.values()) {
    p.games.sort((a, b) => a.week - b.week);
    p.team = p.games[p.games.length - 1]?.team ?? p.team;
    const key = normName(p.name);
    index.set(key, [...(index.get(key) ?? []), p]);
  }
  return index;
}

export type Game = {
  id: string;
  week: number;
  date: string;
  kickoff: string;
  away: string;
  home: string;
  spread: number | null;
  total: number | null;
  awayMl: number | null;
  homeMl: number | null;
};

/** A New York wall-clock time as UTC ISO (NFL kickoffs are listed in Eastern time). */
export function nyToUtcIso(date: string, time: string): string {
  const guess = new Date(`${date}T${time || '13:00'}:00Z`);
  const part = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })
    .formatToParts(guess)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-]\d+)/.exec(part ?? '');
  const offset = m ? Number(m[1]) : -5;
  return new Date(guess.getTime() - offset * 3_600_000).toISOString();
}

export function parseSchedule(csv: string, season: number): Game[] {
  return records(csv)
    .filter((r) => num(r.season) === season && r.away_team && r.home_team)
    .map((r) => ({
      id: r.game_id,
      week: num(r.week),
      date: r.gameday,
      kickoff: nyToUtcIso(r.gameday, r.gametime),
      away: r.away_team,
      home: r.home_team,
      spread: numOrNull(r.spread_line),
      total: numOrNull(r.total_line),
      awayMl: numOrNull(r.away_moneyline),
      homeMl: numOrNull(r.home_moneyline),
    }));
}

/** Latest injury-report status per player for one week, keyed "team|name". */
export function parseInjuries(csv: string, season: number, week: number): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of records(csv)) {
    if (num(r.season) !== season || num(r.week) !== week || !r.report_status) continue;
    out.set(`${r.team}|${normName(r.full_name)}`, r.report_status);
  }
  return out;
}

const SQRT2 = Math.sqrt(2);
function erf(x: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
export const normCdf = (z: number) => 0.5 * (1 + erf(z / SQRT2));
const logit = (p: number) => {
  const q = Math.min(Math.max(p, 1e-3), 1 - 1e-3);
  return Math.log(q / (1 - q));
};
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export type Chance = { p: number; n: number; mean: number };

/** Chance a player reaches `threshold` of `stat` in a game played in `week`, from his games before it. */
export function legChance(games: PlayerGame[], stat: StatKey, threshold: number, week: number): Chance | null {
  const prev = games.filter((g) => g.week < week);
  if (prev.length < MIN_GAMES) return null;
  const ws = prev.map((g) => MODEL.recency ** (week - g.week));
  const W = ws.reduce((a, b) => a + b, 0);
  const xs = prev.map((g) => g.v[stat]);
  const mean = xs.reduce((a, x, i) => a + ws[i] * x, 0) / W;
  if (stat === 'tds' || stat === 'passing_tds') {
    const lambda = (mean * W + 0.25) / (W + 1);
    let below = 0;
    let term = Math.exp(-lambda);
    for (let k = 0; k < threshold; k++) {
      below += term;
      term *= lambda / (k + 1);
    }
    return { p: clamp(1 - below, 0.02, MODEL.maxTd), n: prev.length, mean };
  }
  const sd = Math.sqrt(xs.reduce((a, x, i) => a + ws[i] * (x - mean) ** 2, 0) / W) + (stat === 'receptions' ? 0.7 : 3);
  const raw = 1 - normCdf((threshold - 0.5 - mean) / sd);
  const p = sigmoid(MODEL.calA * logit(raw) + MODEL.calB);
  return { p: clamp(p, 0.02, MODEL.maxPlayer), n: prev.length, mean };
}

const impliedProb = (ml: number) => (ml < 0 ? -ml / (-ml + 100) : 100 / (ml + 100));
/** Home team's chance to win from the two moneylines, with the book's margin taken out. */
export function homeWinChance(g: Game): number | null {
  if (g.homeMl == null || g.awayMl == null) return null;
  const h = impliedProb(g.homeMl);
  const a = impliedProb(g.awayMl);
  return h / (h + a);
}

export type KMarket = {
  ticker: string;
  event_ticker: string;
  title: string;
  yes_sub_title?: string;
  floor_strike?: number | null;
  yes_ask_dollars?: string;
  yes_bid_dollars?: string;
  volume_fp?: string;
};

const MONTHS: Record<string, string> = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' };

/** The schedule game a Kalshi event ticker (e.g. KXNFLRECYDS-26DEC17SFLAC) is about. */
export function gameForEvent(eventTicker: string, games: Game[]): Game | null {
  const m = /-(\d\d)([A-Z]{3})(\d\d)([A-Z]+)$/.exec(eventTicker);
  if (!m || !MONTHS[m[2]]) return null;
  const date = `20${m[1]}-${MONTHS[m[2]]}-${m[3]}`;
  return (
    games.find(
      (g) => g.date === date && [kalshiTeam(g.away) + kalshiTeam(g.home), kalshiTeam(g.home) + kalshiTeam(g.away)].includes(m[4]),
    ) ?? null
  );
}

export type Leg = {
  ticker: string;
  gameId: string;
  game: string;
  kickoff: string;
  kind: 'player' | 'game';
  group: string;
  label: string;
  player?: string;
  team: string;
  ask: number;
  bid: number | null;
  p: number;
  edge: number;
  games?: number;
  avg?: number;
  injury?: string;
  basis: string;
};

const BAD_STATUS = new Set(['Out', 'Doubtful']);
const price = (s: string | undefined) => (s === undefined || s === '' ? null : Number(s));

function playerFor(index: PlayerIndex, name: string, team: string): Player | null {
  const found = index.get(normName(name)) ?? [];
  return found.find((p) => p.team === team) ?? (found.length === 1 ? found[0] : null);
}

export function propLegs(
  series: string,
  markets: KMarket[],
  games: Game[],
  index: PlayerIndex,
  injuries: Map<string, string>,
  now: number,
): Leg[] {
  const spec = PROP_SERIES[series];
  if (!spec) return [];
  const legs: Leg[] = [];
  for (const m of markets) {
    const g = gameForEvent(m.event_ticker, games);
    const ask = price(m.yes_ask_dollars);
    if (!g || Date.parse(g.kickoff) <= now || ask == null || ask <= 0.01 || ask >= 0.99 || m.floor_strike == null) continue;
    const code = m.ticker.split('-')[2] ?? '';
    const team = [g.away, g.home].sort((a, b) => kalshiTeam(b).length - kalshiTeam(a).length).find((t) => code.startsWith(kalshiTeam(t)));
    const name = m.title.split(':')[0].trim();
    if (!team || !name) continue;
    const player = playerFor(index, name, team);
    if (!player) continue;
    const threshold = Math.floor(m.floor_strike) + 1;
    const c = legChance(player.games, spec.stat, threshold, g.week);
    if (!c) continue;
    const injury = injuries.get(`${team}|${normName(name)}`);
    legs.push({
      ticker: m.ticker,
      gameId: g.id,
      game: `${g.away} @ ${g.home}`,
      kickoff: g.kickoff,
      kind: 'player',
      group: `${g.id}|${normName(name)}|${spec.stat}`,
      label: `${name} ${threshold}+ ${spec.label}`,
      player: name,
      team,
      ask,
      bid: price(m.yes_bid_dollars),
      p: c.p,
      edge: c.p - ask,
      games: c.n,
      avg: c.mean,
      injury,
      basis: `${c.n} games, average ${c.mean.toFixed(1)}`,
    });
  }
  return legs;
}

export function gameLegs(series: string, markets: KMarket[], games: Game[], now: number): Leg[] {
  const legs: Leg[] = [];
  for (const m of markets) {
    const g = gameForEvent(m.event_ticker, games);
    const ask = price(m.yes_ask_dollars);
    if (!g || Date.parse(g.kickoff) <= now || ask == null || ask <= 0.01 || ask >= 0.99) continue;
    const code = m.ticker.split('-')[2] ?? '';
    const teamOf = (c: string) => [g.away, g.home].find((t) => kalshiTeam(t) === c.replace(/\d+$/, ''));
    let p: number | null = null;
    let team = '';
    let group = '';
    let basis = '';
    if (series === 'KXNFLGAME') {
      const t = teamOf(code);
      const home = homeWinChance(g);
      if (!t || home == null) continue;
      p = t === g.home ? home : 1 - home;
      team = t;
      group = `${g.id}|ml`;
      basis = 'sportsbook moneyline';
    } else if (series === 'KXNFLSPREAD') {
      const t = teamOf(code);
      if (!t || g.spread == null || m.floor_strike == null) continue;
      const margin = t === g.home ? g.spread : -g.spread;
      p = 1 - normCdf((m.floor_strike - margin) / MODEL.marginSd);
      team = t;
      group = `${g.id}|spread|${t}`;
      basis = `sportsbook line ${t} ${margin >= 0 ? '−' : '+'}${Math.abs(margin)}`;
    } else if (series === 'KXNFLTOTAL') {
      if (g.total == null || m.floor_strike == null) continue;
      p = 1 - normCdf((m.floor_strike - g.total) / MODEL.totalSd);
      group = `${g.id}|total`;
      basis = `sportsbook total ${g.total}`;
    }
    if (p == null) continue;
    p = clamp(p, 0.02, 0.98);
    legs.push({
      ticker: m.ticker,
      gameId: g.id,
      game: `${g.away} @ ${g.home}`,
      kickoff: g.kickoff,
      kind: 'game',
      group,
      label: m.title.replace(/\?$/, '').replace(/^Full Game: /, `${g.away}-${g.home} `),
      team,
      ask,
      bid: price(m.yes_bid_dollars),
      p,
      edge: p - ask,
      basis,
    });
  }
  return legs;
}

/** One leg per player stat or game line: the threshold whose stats chance beats Kalshi's price by the most. */
export function bestPerGroup(legs: Leg[]): Leg[] {
  const best = new Map<string, Leg>();
  for (const l of legs) {
    const cur = best.get(l.group);
    if (!cur || l.edge > cur.edge) best.set(l.group, l);
  }
  return [...best.values()].sort((a, b) => b.edge - a.edge);
}

export type Combo = { legs: Leg[]; chance: number; price: number; value: number; games: number };

/** Combos of 2..MAX_COMBO_LEGS legs: the surest legs that still beat their price, added one at a time. */
export function comboLadder(legs: Leg[]): Combo[] {
  const surest = new Map<string, Leg>();
  for (const l of legs) {
    if (l.edge < COMBO_MIN_EDGE || l.p < COMBO_MIN_CHANCE || (l.injury && BAD_STATUS.has(l.injury))) continue;
    const cur = surest.get(l.group);
    if (!cur || l.p > cur.p) surest.set(l.group, l);
  }
  const pool = [...surest.values()].sort((a, b) => b.p - a.p || b.edge - a.edge);
  const picked: Leg[] = [];
  const out: Combo[] = [];
  for (const l of pool) {
    if (picked.some((x) => x.kind === 'player' && l.kind === 'player' && x.gameId === l.gameId && x.player === l.player)) continue;
    if (picked.some((x) => x.kind === 'game' && l.kind === 'game' && x.gameId === l.gameId && x.group.split('|')[1] === l.group.split('|')[1])) continue;
    picked.push(l);
    if (picked.length < 2) continue;
    const chance = picked.reduce((a, x) => a * x.p, 1);
    const cost = picked.reduce((a, x) => a * x.ask, 1);
    out.push({ legs: [...picked], chance, price: cost, value: chance / cost - 1, games: new Set(picked.map((x) => x.gameId)).size });
    if (picked.length >= MAX_COMBO_LEGS) break;
  }
  return out;
}

export type NflBoard = {
  asOf: string;
  season: number;
  week: number | null;
  games: { id: string; label: string; kickoff: string; spread: number | null; total: number | null; legs: number }[];
  rated: number;
  value: number;
  legs: Leg[];
  /** Every rated leg, every threshold: saved by the tracker, left out of the public response. */
  allLegs?: Leg[];
  ladder: Combo[];
  byGame: Record<string, Combo[]>;
  dataThrough: number | null;
};

export function nflBoard(args: {
  season: number;
  markets: Record<string, KMarket[]>;
  scheduleCsv: string;
  statsCsv: string;
  injuriesCsv: string;
  now: number;
}): NflBoard {
  const { season, markets, now } = args;
  const games = parseSchedule(args.scheduleCsv, season);
  const index = buildPlayerIndex(args.statsCsv, season);
  const upcoming = games.filter((g) => Date.parse(g.kickoff) > now).sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  const week = upcoming[0]?.week ?? null;
  const injuries = week == null ? new Map<string, string>() : parseInjuries(args.injuriesCsv, season, week);
  const all: Leg[] = [];
  for (const [series, ms] of Object.entries(markets)) {
    if (PROP_SERIES[series]) all.push(...propLegs(series, ms, games, index, injuries, now));
    else if ((GAME_SERIES as readonly string[]).includes(series)) all.push(...gameLegs(series, ms, games, now));
  }
  const best = bestPerGroup(all);
  const byGame: Record<string, Combo[]> = {};
  for (const id of new Set(all.map((l) => l.gameId))) {
    const ladder = comboLadder(all.filter((l) => l.gameId === id));
    if (ladder.length) byGame[id] = ladder;
  }
  let dataThrough: number | null = null;
  for (const ps of index.values()) for (const p of ps) for (const g of p.games) dataThrough = Math.max(dataThrough ?? 0, g.week);
  const counts = new Map<string, number>();
  for (const l of best) counts.set(l.gameId, (counts.get(l.gameId) ?? 0) + 1);
  return {
    asOf: new Date(now).toISOString(),
    season,
    week,
    games: upcoming
      .filter((g) => counts.has(g.id))
      .map((g) => ({ id: g.id, label: `${g.away} @ ${g.home}`, kickoff: g.kickoff, spread: g.spread, total: g.total, legs: counts.get(g.id) ?? 0 })),
    rated: best.length,
    value: best.filter((l) => l.edge >= COMBO_MIN_EDGE).length,
    legs: best.slice(0, 300),
    allLegs: all,
    ladder: comboLadder(all),
    byGame,
    dataThrough,
  };
}

/** Large trades worth recording from Kalshi's public trade feed: at least this many dollars paid by the taker. */
export const BIG_TRADE_DOLLARS = 250;

export type KTrade = {
  trade_id: string;
  ticker: string;
  created_time: string;
  taker_side: 'yes' | 'no';
  yes_price_dollars: string;
  no_price_dollars: string;
  count_fp: string;
};

export type TradeRow = {
  trade_id: string;
  ticker: string;
  title?: string | null;
  ts: string;
  side: string;
  price: number;
  contracts: number;
  notional: number;
  result?: string | null;
};

/** An NFL trade as the taker made it (side and price paid), or null when it isn't NFL or isn't big. */
export function bigNflTrade(t: KTrade, min = BIG_TRADE_DOLLARS): TradeRow | null {
  if (!t.ticker.startsWith('KXNFL')) return null;
  const price = Number(t.taker_side === 'yes' ? t.yes_price_dollars : t.no_price_dollars);
  const contracts = Number(t.count_fp);
  const notional = price * contracts;
  if (!Number.isFinite(notional) || notional < min) return null;
  return { trade_id: t.trade_id, ticker: t.ticker, ts: t.created_time, side: t.taker_side, price, contracts, notional };
}

/** Profit per $1 of following a bet bought at `price` on `side`, once the market settled to `result`. */
export const followProfit = (side: string, price: number, result: string) =>
  side === result ? (1 - price) / price : -1;

export type FollowRecord = { settled: number; won: number; avgPrice: number | null; perDollar: number | null };

export function followRecord(rows: { side: string; price: number; result?: string | null }[]): FollowRecord {
  const done = rows.filter((r) => r.result === 'yes' || r.result === 'no');
  if (!done.length) return { settled: 0, won: 0, avgPrice: null, perDollar: null };
  return {
    settled: done.length,
    won: done.filter((r) => r.side === r.result).length,
    avgPrice: done.reduce((a, r) => a + r.price, 0) / done.length,
    perDollar: done.reduce((a, r) => a + followProfit(r.side, r.price, r.result!), 0) / done.length,
  };
}

/** How our ratings did: legs grouped by the stats chance we gave them, against how often they landed. */
export function calibration(rows: { p: number; result?: string | null }[]) {
  const bins = [0, 0.2, 0.4, 0.6, 0.8, 1.01];
  return bins.slice(0, -1).map((lo, i) => {
    const inBin = rows.filter((r) => (r.result === 'yes' || r.result === 'no') && r.p >= lo && r.p < bins[i + 1]);
    return {
      from: lo,
      to: Math.min(1, bins[i + 1]),
      n: inBin.length,
      rated: inBin.length ? inBin.reduce((a, r) => a + r.p, 0) / inBin.length : null,
      landed: inBin.length ? inBin.filter((r) => r.result === 'yes').length / inBin.length : null,
    };
  });
}
