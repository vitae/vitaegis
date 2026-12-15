import { describe, expect, it } from 'vitest';
import {
  bigNflTrade,
  calibration,
  comboLadder,
  followProfit,
  followRecord,
  gameForEvent,
  gameLegs,
  homeWinChance,
  legChance,
  normName,
  nyToUtcIso,
  parseCsv,
  propLegs,
  type Game,
  type Leg,
  type PlayerGame,
} from './kalshirust-nfl';

const game: Game = {
  id: '2026_15_SF_LAC',
  week: 15,
  date: '2026-12-17',
  kickoff: '2026-12-18T01:15:00.000Z',
  away: 'SF',
  home: 'LAC',
  spread: -11.5,
  total: 49.5,
  awayMl: -690,
  homeMl: 497,
};
const before = Date.parse('2026-12-16T00:00:00Z');

const logs = (stat: 'receiving_yards' | 'tds', values: number[]): PlayerGame[] =>
  values.map((x, i) => ({
    week: i + 1,
    team: 'SF',
    v: { receiving_yards: 0, rushing_yards: 0, passing_yards: 0, receptions: 0, tds: 0, passing_tds: 0, [stat]: x },
  }));

describe('parseCsv', () => {
  it('handles quotes, commas inside quotes and CRLF', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n1,2')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['1', '2'],
    ]);
  });
});

describe('names and times', () => {
  it('drops suffixes and punctuation', () => {
    expect(normName('Deebo Samuel Sr.')).toBe('deebo samuel');
    expect(normName("Ja'Marr Chase")).toBe('jamarr chase');
  });
  it('converts Eastern kickoffs to UTC across daylight saving', () => {
    expect(nyToUtcIso('2026-12-17', '20:15')).toBe('2026-12-18T01:15:00.000Z');
    expect(nyToUtcIso('2026-09-13', '13:00')).toBe('2026-09-13T17:00:00.000Z');
  });
  it('matches a Kalshi event ticker to the schedule game, with Kalshi team codes', () => {
    expect(gameForEvent('KXNFLRECYDS-26DEC17SFLAC', [game])?.id).toBe(game.id);
    const jax = { ...game, id: 'j', date: '2026-12-14', away: 'PIT', home: 'JAX' };
    expect(gameForEvent('KXNFLGAME-26DEC14PITJAC', [jax])?.id).toBe('j');
    expect(gameForEvent('KXNFLGAME-26DEC18SFLAC', [game])).toBeNull();
  });
});

describe('legChance', () => {
  it('needs enough games before the week', () => {
    expect(legChance(logs('receiving_yards', [50, 60, 70]), 'receiving_yards', 40, 15)).toBeNull();
  });
  it('rates a low line high but never above 90%', () => {
    const c = legChance(logs('receiving_yards', [80, 90, 85, 95, 100, 88]), 'receiving_yards', 10, 15)!;
    expect(c.p).toBe(0.9);
    expect(c.n).toBe(6);
  });
  it('rates a line near the average close to even', () => {
    const c = legChance(logs('receiving_yards', [30, 70, 40, 60, 50, 50]), 'receiving_yards', 50, 15)!;
    expect(c.p).toBeGreaterThan(0.35);
    expect(c.p).toBeLessThan(0.55);
  });
  it('uses only games before the week being rated', () => {
    const g = logs('receiving_yards', [10, 10, 10, 10, 200, 200]);
    expect(legChance(g, 'receiving_yards', 50, 5)!.n).toBe(4);
  });
  it('rates touchdowns with a Poisson chance', () => {
    const c = legChance(logs('tds', [1, 0, 1, 0, 1, 0]), 'tds', 1, 15)!;
    expect(c.p).toBeGreaterThan(0.25);
    expect(c.p).toBeLessThan(0.5);
  });
});

describe('legs', () => {
  it('rates a player prop and skips started games', () => {
    const index = new Map([['deebo samuel', [{ name: 'Deebo Samuel Sr.', team: 'SF', position: 'WR', games: logs('receiving_yards', [60, 55, 50, 65, 45, 58]) }]]]);
    const m = {
      ticker: 'KXNFLRECYDS-26DEC17SFLAC-SFDSAMUEL19-25',
      event_ticker: 'KXNFLRECYDS-26DEC17SFLAC',
      title: 'Deebo Samuel Sr.: 25+ receiving yards',
      floor_strike: 24.5,
      yes_ask_dollars: '0.6900',
      yes_bid_dollars: '0.6400',
    };
    const [leg] = propLegs('KXNFLRECYDS', [m], [game], index, new Map([['SF|deebo samuel', 'Questionable']]), before);
    expect(leg.label).toBe('Deebo Samuel Sr. 25+ receiving yards');
    expect(leg.team).toBe('SF');
    expect(leg.p).toBeGreaterThan(0.8);
    expect(leg.injury).toBe('Questionable');
    expect(propLegs('KXNFLRECYDS', [m], [game], index, new Map(), Date.parse(game.kickoff) + 1)).toEqual([]);
  });
  it('rates moneyline, spread and total from the sportsbook line', () => {
    expect(homeWinChance(game)!).toBeCloseTo(0.161, 2);
    const ms = (ticker: string, title: string, floor: number | null) => ({
      ticker,
      event_ticker: ticker.split('-').slice(0, 2).join('-'),
      title,
      floor_strike: floor,
      yes_ask_dollars: '0.50',
    });
    const [ml] = gameLegs('KXNFLGAME', [ms('KXNFLGAME-26DEC17SFLAC-SF', 'San Francisco wins', null)], [game], before);
    expect(ml.p).toBeCloseTo(0.839, 2);
    const [sp] = gameLegs('KXNFLSPREAD', [ms('KXNFLSPREAD-26DEC17SFLAC-SF12', 'San Francisco wins by over 11.5 points?', 11.5)], [game], before);
    expect(sp.p).toBeCloseTo(0.5, 2);
    const [tot] = gameLegs('KXNFLTOTAL', [ms('KXNFLTOTAL-26DEC17SFLAC-50', 'Full Game: over 49.5 points scored?', 49.5)], [game], before);
    expect(tot.p).toBeCloseTo(0.5, 2);
  });
});

describe('comboLadder', () => {
  const leg = (group: string, p: number, ask: number, extra: Partial<Leg> = {}): Leg => ({
    ticker: `${group}-${p}`,
    gameId: 'g',
    game: 'SF @ LAC',
    kickoff: '',
    kind: 'player',
    group,
    label: group,
    player: group,
    team: 'SF',
    ask,
    bid: null,
    p,
    edge: p - ask,
    basis: '',
    ...extra,
  });
  it('adds the surest value legs one at a time and multiplies chance and price', () => {
    const ladder = comboLadder([leg('a', 0.85, 0.8), leg('b', 0.75, 0.7), leg('c', 0.7, 0.75), leg('d', 0.65, 0.55)]);
    expect(ladder.map((x) => x.legs.map((l) => l.group))).toEqual([
      ['a', 'b'],
      ['a', 'b', 'd'],
    ]);
    expect(ladder[0].chance).toBeCloseTo(0.6375);
    expect(ladder[0].price).toBeCloseTo(0.56);
  });
  it('keeps the surest threshold per player stat and skips players ruled out', () => {
    const ladder = comboLadder([leg('a', 0.85, 0.8), leg('a', 0.7, 0.5), leg('b', 0.8, 0.7), leg('c', 0.9, 0.5, { injury: 'Out' })]);
    expect(ladder[0].legs.map((l) => l.p)).toEqual([0.85, 0.8]);
  });
});

describe('tracker helpers', () => {
  const trade = (ticker: string, side: 'yes' | 'no', yes: string, count: string) => ({
    trade_id: 't',
    ticker,
    created_time: '2026-12-15T02:32:03Z',
    taker_side: side,
    yes_price_dollars: yes,
    no_price_dollars: (1 - Number(yes)).toFixed(4),
    count_fp: count,
  });
  it('keeps big NFL trades priced at what the taker paid', () => {
    expect(bigNflTrade(trade('KXNFLGAME-26DEC14PITJAC-PIT', 'no', '0.1600', '400'))).toMatchObject({ side: 'no', price: 0.84, notional: 336 });
    expect(bigNflTrade(trade('KXNFLGAME-26DEC14PITJAC-PIT', 'yes', '0.1600', '400'))).toBeNull();
    expect(bigNflTrade(trade('KXBTC15M-X', 'yes', '0.5', '10000'))).toBeNull();
  });
  it('scores paper copies per $1', () => {
    expect(followProfit('yes', 0.25, 'yes')).toBeCloseTo(3);
    expect(followProfit('no', 0.8, 'yes')).toBe(-1);
    const r = followRecord([
      { side: 'yes', price: 0.5, result: 'yes' },
      { side: 'no', price: 0.5, result: 'yes' },
      { side: 'yes', price: 0.5, result: null },
    ]);
    expect(r).toMatchObject({ settled: 2, won: 1, avgPrice: 0.5, perDollar: 0 });
  });
  it('bins ratings against what landed', () => {
    const bins = calibration([
      { p: 0.85, result: 'yes' },
      { p: 0.82, result: 'no' },
      { p: 0.1, result: 'no' },
      { p: 0.5, result: null },
    ]);
    expect(bins[4]).toMatchObject({ n: 2, landed: 0.5 });
    expect(bins[0]).toMatchObject({ n: 1, landed: 0 });
    expect(bins[2].n).toBe(0);
  });
});
