import { describe, expect, it } from 'vitest';
import { betOf, combosOf, comboBoard, droppedOf, legsOf, marketsFromPicks, movesWith, replayCombos, type ComboRow, type PickRow } from './kalshirust-combos';

const leg = (name: string, side: 'yes' | 'no', p: number, ask: number, w = 'A') => ({
  name,
  ticker: `KX${name}15M-${w}`,
  side,
  p,
  ask,
  strike: 100,
});
const res = (name: string, result: 'yes' | 'no', w = 'A') => ({ ticker: `KX${name}15M-${w}`, result, settle: 101 });

const row = (over: Partial<ComboRow>): ComboRow => ({
  id: 'x',
  ts: '2026-12-14T22:28:00Z',
  close_ts: '2026-12-14T22:30:00Z',
  rule: 'btc_eth',
  secs_left: 120,
  legs: [leg('BTC', 'yes', 0.8, 0.81), leg('ETH', 'no', 0.7, 0.71)],
  leg_results: null,
  n_legs: 2,
  wanted_legs: 2,
  quotes: 2,
  quoted_ask: 0.6,
  legs_ask: 0.5751,
  legs_mid: 0.56,
  price: 0.6,
  priced_by: 'quote',
  stake: 5,
  contracts: 8.33,
  fee: 0.09,
  note: '',
  won: null,
  pnl: null,
  ...over,
});

describe('combo bets', () => {
  it('joins each leg to its result and names the legs that missed', () => {
    const b = betOf(row({ leg_results: [res('BTC', 'yes'), res('ETH', 'yes')], won: false, pnl: -5.09 }));
    expect(b.legs.map((l) => l.hit)).toEqual([true, false]);
    expect(b.missed).toEqual(['ETH']);
    expect(b.ifWins).toBeCloseTo(8.33 - 8.33 * 0.6 - 0.09, 2);
    expect(b.pricedBy).toBe('quote');
  });

  it('leaves results open until they arrive and skips malformed legs', () => {
    expect(legsOf({ legs: [leg('BTC', 'yes', 0.8, 0.81), { name: 'bad' }], leg_results: null })).toEqual([
      expect.objectContaining({ name: 'BTC', hit: null, result: null }),
    ]);
  });

  it('reads the markets the bot left out from its note', () => {
    expect(droppedOf('BNB not in KXMVE; GOLD needs NO, KXMVE takes YES only; no maker quoted')).toEqual([
      'BNB not in KXMVE',
      'GOLD needs NO, KXMVE takes YES only',
    ]);
    expect(droppedOf(null)).toEqual([]);
  });

  it('scores each combo type and each market once per window', () => {
    const settled = [res('BTC', 'yes'), res('ETH', 'no')];
    const b = comboBoard([
      row({ id: '1', leg_results: settled, won: true, pnl: 3.24 }),
      row({ id: '2', rule: 'all', legs: [leg('BTC', 'yes', 0.8, 0.81), leg('ETH', 'no', 0.7, 0.71), leg('SOL', 'yes', 0.6, 0.61)], leg_results: [...settled, res('SOL', 'no')], won: false, pnl: -5.1 }),
      row({ id: '3', ts: '2026-12-14T22:43:00Z', close_ts: '2026-12-14T22:45:00Z', legs: [leg('BTC', 'yes', 0.9, 0.91, 'B'), leg('ETH', 'yes', 0.9, 0.91, 'B')] }),
    ]);
    expect(b.bets[0].id).toBe('3');
    expect(b.windows).toBe(2);
    expect(b.rules.map((r) => [r.rule, r.bets, r.settled, r.won, r.pnl])).toEqual([
      ['btc_eth', 2, 1, 1, 3.24],
      ['all', 1, 1, 0, -5.1],
    ]);
    const btc = b.markets.find((m) => m.name === 'BTC')!;
    expect([btc.picks, btc.settled, btc.right]).toEqual([2, 1, 1]);
    expect(b.markets.find((m) => m.name === 'SOL')!.right).toBe(0);
  });

  it('marks a real-money bet and works out what the prices say it should make', () => {
    const b = betOf(row({ live: true, rule: 'big5' }));
    expect(b.live).toBe(true);
    expect(b.expected).toBeCloseTo(0.56 * 8.33 - (8.33 * 0.6 + 0.09), 2);
    expect(betOf(row({})).live).toBe(false);
  });
});

const pick = (close: string, name: string, side: 'yes' | 'no', hit: boolean, p = 0.8): PickRow => ({ close_ts: close, name, side, p, commodity: null, hit });

describe('market picks', () => {
  const coins = ['ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE', 'ZEC'];
  const win = (close: string, miss: string[] = []) => [
    ...['BTC', ...coins, 'NEAR', 'GOLD', 'SILVER', 'BRENT'].map((n) => pick(close, n, 'yes', !miss.includes(n))),
  ];
  const picks = [...win('w1'), ...win('w2', ['SOL']), ...win('w3', ['NEAR', 'BRENT']), ...win('w4', ['GOLD'])];

  it('ranks markets by how often they were right and marks the best 8', () => {
    const m = marketsFromPicks(picks);
    expect(m[0].name).toBe('BTC');
    expect(m.find((x) => x.name === 'SOL')?.right).toBe(3);
    expect(m.find((x) => x.name === 'GOLD')?.commodity).toBe(true);
    expect(m.filter((x) => x.inBestMixed)).toHaveLength(8);
  });

  it('builds the same combos as the bot and replays them', () => {
    const order = marketsFromPicks(picks).map((m) => m.name);
    const c = new Map(combosOf(win('w'), order));
    expect(c.get('alt7')?.map((p) => p.name)).toEqual(coins);
    expect(c.get('alt8')?.[7].name).not.toBe('BTC');
    expect(c.get('btc_eth')?.map((p) => p.name)).toEqual(['ETH', 'BTC']);
    expect(c.get('gold_silver')?.map((p) => p.name)).toEqual(['GOLD', 'SILVER']);
    expect(c.get('eth_doge_bnb')?.map((p) => p.name)).toEqual(['ETH', 'DOGE', 'BNB']);
    expect(c.get('best8_mixed')).toHaveLength(8);
    expect(c.get('big5')?.map((p) => p.name)).toEqual(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE']);
    expect(c.get('big3')?.map((p) => p.name)).toEqual(['BTC', 'SOL', 'XRP']);
    expect(c.has('btc_eth_metals')).toBe(false);
    expect(c.get('best8_mixed')?.some((p) => p.name === 'BTC')).toBe(false);
    expect([...c.values()].flat().some((p) => p.name === 'BRENT')).toBe(false);
    const { replay, windows } = replayCombos(picks, marketsFromPicks(picks));
    expect(windows).toBe(4);
    const alt7 = replay.find((r) => r.rule === 'alt7');
    expect([alt7?.allRight, alt7?.windows, alt7?.worst?.name]).toEqual([3, 4, 'SOL']);
  });

  it('measures how often oil finished the same way as each market', () => {
    const rows = movesWith(picks, ['BRENT']);
    const near = rows.find((r) => r.other === 'NEAR');
    expect([near?.windows, near?.same]).toEqual([4, 4]);
    const btc = rows.find((r) => r.other === 'BTC');
    expect([btc?.windows, btc?.same]).toEqual([4, 3]);
  });
});
