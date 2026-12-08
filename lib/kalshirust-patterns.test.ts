import { describe, expect, it } from 'vitest';
import type { Trade, WindowRow } from './kalshirust';
import {
  comebackRecord,
  comebackTrades,
  hermesByTune,
  hermesRecord,
  hermesTrades,
  hermesTune,
  dailyRecord,
  paperIdeas,
  paperByLead,
  leadSetupRecord,
  topPaperTrades,
  breakdowns,
  cellSignal,
  edgeMath,
  findings,
  ledgerRows,
  liveOutcome,
  liveTally,
  wilson,
  windowCloseMs,
} from './kalshirust-patterns';

const CLOSE = Date.parse('2026-12-05T10:45:00Z');

function trade(over: Partial<Trade> = {}): Trade {
  return {
    id: Math.random().toString(36).slice(2),
    slot: 'fav',
    at: new Date(CLOSE - 600_000).toISOString(),
    ticker: 'KXBTC15M-26DEC050545-45',
    source: 'bot',
    mode: 'NORMAL',
    live: true,
    closeTime: new Date(CLOSE).toISOString(),
    spot: 43_500,
    strike: 44_000,
    secondsToClose: 600,
    enteredAfterOpenSecs: 300,
    result: 'no',
    pnlCents: 25,
    settledAt: new Date(CLOSE + 8_000).toISOString(),
    yesBidCents: 5,
    yesAskCents: 6,
    note: null,
    orderId: null,
    side: 'no',
    priceCents: 95,
    count: 5,
    costCents: 475,
    feeCents: 2,
    modelProb: 0.01,
    edgeCents: 3,
    pWin: 0.99,
    marketPWin: 0.95,
    evCents: 15,
    maxWinCents: 23,
    ...over,
  };
}

const lost = (over: Partial<Trade> = {}) => trade({ result: 'yes', pnlCents: -477, ...over });

describe('wilson', () => {
  it('has no range without a sample', () => {
    expect(wilson(0, 0)).toBeNull();
  });
  it('brackets the observed rate and narrows with more trades', () => {
    const few = wilson(5, 7)!;
    const many = wilson(500, 700)!;
    expect(few.low).toBeLessThan(5 / 7);
    expect(few.high).toBeGreaterThan(5 / 7);
    expect(many.high - many.low).toBeLessThan(few.high - few.low);
  });
});

describe('edgeMath', () => {
  it('finds the win rate that small wins need to pay for full-stake losses', () => {
    const e = edgeMath([trade(), trade(), trade(), trade(), trade(), lost(), lost()]);
    expect(e).toMatchObject({ settled: 7, wins: 5, losses: 2, netCents: 5 * 25 - 2 * 477 });
    expect(e.avgWinCents).toBe(25);
    expect(e.avgLossCents).toBe(477);
    expect(e.breakEvenWinRate).toBeCloseTo(477 / 502, 6);
    expect(e.winsPerLoss).toBeCloseTo(19.08, 2);
    expect(e.margin).toBeLessThan(0);
    expect(e.feesCents).toBe(14);
    expect(e.feeShareOfWins).toBeCloseTo(10 / 135, 6);
  });

  it('stays unproven until the whole range clears break-even, then calls it', () => {
    expect(edgeMath([trade(), trade(), trade()]).verdict).toBe('unproven');
    const even = Array.from({ length: 200 }, () => trade({ priceCents: 50, pnlCents: 240 }));
    const evenLost = Array.from({ length: 40 }, () => lost({ pnlCents: -260 }));
    expect(edgeMath([...even, ...evenLost]).verdict).toBe('profitable');
    const bad = [
      ...Array.from({ length: 60 }, () => trade()),
      ...Array.from({ length: 40 }, () => lost()),
    ];
    expect(edgeMath(bad).verdict).toBe('losing');
  });

  it('uses the stake at risk as the loss size before any trade has lost', () => {
    const e = edgeMath([trade()]);
    expect(e.avgLossCents).toBe(477);
    expect(e.breakEvenWinRate).toBeCloseTo(477 / 502, 6);
  });

  it('ignores pending trades', () => {
    expect(edgeMath([trade({ result: null, pnlCents: null })]).settled).toBe(0);
  });
});

describe('breakdowns', () => {
  it('cuts settled bot trades by price, entry time, side and gap to the strike', () => {
    const b = breakdowns([
      trade(),
      lost({ priceCents: 93, enteredAfterOpenSecs: 60 }),
      trade({ side: 'yes', result: 'yes', priceCents: 40, spot: 44_010, pnlCents: 300 }),
      trade({ source: 'sniper' }),
      trade({ ticker: 'KXBTCD-26DEC0517' }),
    ]);
    const by = (rows: typeof b.byPrice, label: string) => rows.find((r) => r.label === label)!;
    expect(by(b.byPrice, '95–99¢')).toMatchObject({ trades: 1, wins: 1, pnlCents: 25 });
    expect(by(b.byPrice, '90–94¢')).toMatchObject({ trades: 1, wins: 0, pnlCents: -477 });
    expect(by(b.byPrice, '30–49¢')).toMatchObject({ trades: 1, wins: 1 });
    expect(by(b.byEntry, '0–3 min in').trades).toBe(1);
    expect(by(b.byEntry, '3–6 min in').trades).toBe(2);
    expect(by(b.bySide, 'UP')).toMatchObject({ trades: 1, winRate: 1 });
    expect(by(b.bySide, 'DOWN')).toMatchObject({ trades: 2, winRate: 0.5 });
    expect(by(b.byGap, 'under 0.10%').trades).toBe(1);
    expect(by(b.byGap, 'over 1%').trades).toBe(2);
    expect(by(b.byRule, 'Early favourite').trades).toBe(3);
    expect(by(b.byPrice, '95–99¢').needs).toBeCloseTo(0.954, 3);
  });
});

describe('ledgerRows', () => {
  const windowRow = (
    ticker: string,
    closeMs: number,
    settled: number,
    strike: number,
  ): WindowRow => ({
    ticker,
    closedAt: new Date(closeMs + 9_000).toISOString(),
    settled,
    strike,
    outcome: settled >= strike ? 'YES' : 'NO',
    trades: 0,
    enteredAfterOpenSecs: [],
    pnlCents: null,
    hit: null,
  });

  it('snaps a close a few seconds late to its quarter hour', () => {
    expect(windowCloseMs(CLOSE + 9_000)).toBe(CLOSE);
  });

  it('lists every window newest first with its trades and an open window on top', () => {
    const rows = ledgerRows(
      [
        windowRow('KXBTC15M-26DEC050530-30', CLOSE - 900_000, 43_900, 44_000),
        windowRow('KXBTC15M-26DEC050545-45', CLOSE, 44_420, 43_947),
      ],
      [
        lost(),
        trade({
          ticker: 'KXBTC15M-26DEC050600-00',
          closeTime: new Date(CLOSE + 900_000).toISOString(),
          result: null,
          pnlCents: null,
        }),
        trade({ source: 'sniper', ticker: 'KXBTCD-X' }),
      ],
    );
    expect(rows.map((r) => r.ticker)).toEqual([
      'KXBTC15M-26DEC050600-00',
      'KXBTC15M-26DEC050545-45',
      'KXBTC15M-26DEC050530-30',
    ]);
    expect(rows[0]).toMatchObject({ open: true, pnlCents: null, closeMs: CLOSE + 900_000 });
    expect(rows[1]).toMatchObject({ outcome: 'UP', pnlCents: -477, openMs: CLOSE - 900_000 });
    expect(rows[1].trades).toHaveLength(1);
    expect(rows[2]).toMatchObject({ outcome: 'DOWN', trades: [], pnlCents: null });
    expect(rows[2].move).toBeCloseTo(-100 / 44_000, 9);
  });

  it('lists paper trades under their window, scored but kept out of the money', () => {
    const paper = (over: Partial<Trade> = {}) =>
      trade({ source: 'shadow', live: false, slot: 'other', ...over });
    const rows = ledgerRows(
      [windowRow('KXBTC15M-26DEC050545-45', CLOSE, 44_420, 43_947)],
      [
        lost(),
        paper({ side: 'yes', priceCents: 60, result: 'yes', pnlCents: 306 }),
        paper({ side: 'no', priceCents: 40, result: 'yes', pnlCents: -480 }),
        paper({
          ticker: 'KXBTC15M-26DEC050600-00',
          closeTime: new Date(CLOSE + 900_000).toISOString(),
          result: null,
          pnlCents: null,
        }),
      ],
    );
    expect(rows.map((r) => r.ticker)).toEqual([
      'KXBTC15M-26DEC050600-00',
      'KXBTC15M-26DEC050545-45',
    ]);
    expect(rows[0]).toMatchObject({ open: true, trades: [], pnlCents: null });
    expect(rows[0].paper).toHaveLength(1);
    expect(rows[1]).toMatchObject({ outcome: 'UP', pnlCents: -477 });
    expect(rows[1].trades).toHaveLength(1);
    expect(rows[1].paper.map((t) => t.pnlCents)).toEqual([306, -480]);
  });
});

describe('live trades in a window', () => {
  it('adds up only the real-money trades and calls the window by their settled total', () => {
    const paper = trade({ source: 'shadow', live: false, pnlCents: 900 });
    expect(liveTally([trade(), lost(), paper])).toEqual({
      trades: 2,
      settled: 2,
      wins: 1,
      pnlCents: -452,
    });
    expect(liveOutcome([trade(), lost(), paper])).toBe('lost');
    expect(liveOutcome([trade(), trade({ pnlCents: null, result: null })])).toBe('won');
    expect(liveOutcome([trade({ pnlCents: null, result: null })])).toBe('open');
    expect(liveOutcome([paper, trade({ live: false })])).toBeNull();
  });
});

describe('paper trade tracking', () => {
  const paper = (over: Partial<Trade> = {}) =>
    trade({
      source: 'shadow',
      live: false,
      slot: 'other',
      priceCents: 65,
      note: 'paper lead | 800s left',
      ...over,
    });
  const set = [
    // side NO on a 44,000 strike: 43,900 is 0.227% ahead, 43,950 is 0.114%, 44,050 is behind.
    paper({ spot: 43_900, pnlCents: 200 }),
    paper({ spot: 43_900, pnlCents: 200, at: new Date(CLOSE - 500_000).toISOString() }),
    paper({ spot: 44_050, pnlCents: -480, result: 'yes', ticker: 'KXBTC15M-26DEC050600-00' }),
    paper({ spot: 43_950, pnlCents: 300, ticker: 'KXBTC15M-26DEC050615-15' }),
    paper({ spot: 43_900, pnlCents: 100, secondsToClose: 120, ticker: 'KXBTC15M-26DEC050630-30' }),
    paper({ spot: 43_900, pnlCents: null, result: null, ticker: 'KXBTC15M-26DEC050645-45' }),
  ];

  it('ranks the paper trades that made the most', () => {
    expect(topPaperTrades(set).map((t) => t.pnlCents)).toEqual([300, 200, 200, 100, -480]);
    expect(topPaperTrades(set, 2)).toHaveLength(2);
  });

  it('buckets the first paper trade a window and side by how far BTC led the strike', () => {
    const by = Object.fromEntries(paperByLead(set).map((r) => [r.key, r]));
    expect(by['0.20%+ ahead']).toMatchObject({ trades: 1, wins: 1, pnlCents: 200 });
    expect(by['behind the strike']).toMatchObject({ trades: 1, wins: 0, pnlCents: -480 });
    expect(by['0.06–0.12% ahead']).toMatchObject({ trades: 1, wins: 1, pnlCents: 300 });
    expect(by['0–0.06% ahead'].trades).toBe(0);
  });

  it('scores every lead entry: 55–80c, 5+ minutes left, BTC 0.12% or more past the strike', () => {
    expect(leadSetupRecord(set)).toEqual({ trades: 2, wins: 2, pnlCents: 400 });
    expect(leadSetupRecord([paper({ spot: 43_900, priceCents: 92, pnlCents: 30 })]).trades).toBe(0);
  });
});

describe('cellSignal and findings', () => {
  const cell = (over = {}) => ({
    secsLeft: 540,
    priceLo: 90,
    n: 230,
    avgAskCents: 93.1,
    winPct: 93,
    evCents: -0.5,
    ...over,
  });

  it('calls a cell an edge or a trap only past two standard errors on a real sample', () => {
    expect(cellSignal(cell())).toBe('fair');
    expect(cellSignal(cell({ n: 20, evCents: 30 }))).toBe('thin');
    expect(cellSignal(cell({ winPct: 99, evCents: 5 }))).toBe('edge');
    expect(cellSignal(cell({ priceLo: 60, winPct: 54, evCents: -11.7, n: 162 }))).toBe('trap');
  });

  it('says in plain words that small wins are not covering the losses', () => {
    const trades = [trade(), trade(), trade(), trade(), trade(), lost(), lost()];
    const text = findings(edgeMath(trades), breakdowns(trades), [cell()])
      .map((f) => f.text)
      .join('\n');
    expect(text).toContain('wins 71.4% of the time (5 of 7) and needs 95.0%');
    expect(text).toContain('one loss erases 19.1 wins');
    expect(text).toContain('won 93.0% of 230 times');
    expect(text).toContain('No price and time pocket beats the ask');
  });

  it('has something to say before any trade settles', () => {
    expect(findings(edgeMath([]), breakdowns([]), [])[0].text).toContain('No settled trades');
  });
});

describe('paperIdeas', () => {
  it('groups paper-only trades by the idea in their note and leaves real trades out', () => {
    const rows = paperIdeas([
      trade({ source: 'shadow', note: 'paper jump | 400s left | BTC moved +20$', pnlCents: 120 }),
      trade({ source: 'shadow', note: 'paper jump | 300s left | BTC moved -18$', pnlCents: -380 }),
      trade({ source: 'shadow', note: 'paper favourite at the ask | 700s left', pnlCents: 20 }),
      trade({ source: 'bot', note: 'early favourite | 700s left', pnlCents: 25 }),
    ]);
    const jump = rows.find((r) => r.key === 'paper jump');
    expect(jump).toMatchObject({ trades: 2, wins: 1, pnlCents: -260 });
    expect(rows.find((r) => r.key === 'paper favourite at the ask')).toMatchObject({
      trades: 1,
      wins: 1,
    });
    expect(rows.reduce((a, r) => a + r.trades, 0)).toBe(3);
  });
});

describe("Hermes's paper rule", () => {
  const hermes = (over: Partial<Trade> = {}) =>
    trade({
      source: 'shadow',
      live: false,
      side: 'no',
      priceCents: 22,
      pWin: 0.4,
      note: 'paper hermes | tune 20261207-2105 | 300s left | chart gives it 40% against an ask of 22c | entry 1 this side',
      ...over,
    });
  const set = [
    hermes({ at: '2026-12-07T22:00:00Z', pnlCents: 350 }),
    hermes({ at: '2026-12-07T22:15:00Z', pnlCents: -110 }),
    hermes({ at: '2026-12-08T03:00:00Z', pnlCents: null, settledAt: null, result: null }),
    hermes({
      at: '2026-12-08T02:00:00Z',
      pnlCents: -110,
      note: 'paper hermes | tune 20261208-0140 | 200s left | chart gives it 40% against an ask of 22c',
    }),
    trade({ source: 'shadow', live: false, note: 'paper comeback | 400s left', pnlCents: 500 }),
    trade({ pnlCents: 25 }),
  ];

  it('keeps only its own entries, newest first, and reads the tune from the note', () => {
    const list = hermesTrades(set);
    expect(list).toHaveLength(4);
    expect(list[0].at).toBe('2026-12-08T03:00:00Z');
    expect(hermesTune(list[0])).toBe('20261207-2105');
    expect(hermesTune(trade({ note: 'paper comeback | 400s left' }))).toBeNull();
  });

  it('counts its live entries and the live comeback8 as their own rules', () => {
    const live = trade({ live: true, note: 'hermes | tune 20261208-0140 | 200s left' });
    expect(hermesTrades([live])).toHaveLength(1);
    expect(comebackTrades([trade({ live: true, note: 'comeback8 | 300s left' })])).toHaveLength(1);
  });

  it('totals the settled entries and leaves the open one out of the money', () => {
    const r = hermesRecord(set);
    expect(r).toMatchObject({ trades: 4, settled: 3, wins: 1, pnlCents: 130, live: 0 });
    expect(r.expectedWinRate).toBeCloseTo(0.4);
  });

  it('splits the record by tune, the latest tune first', () => {
    const rows = hermesByTune(set);
    expect(rows.map((r) => r.tune)).toEqual(['20261207-2105', '20261208-0140']);
    expect(rows[0]).toMatchObject({ trades: 3, settled: 2, wins: 1, pnlCents: 240 });
    expect(rows[1]).toMatchObject({ trades: 1, settled: 1, wins: 0, pnlCents: -110 });
  });
});

describe('the comeback idea and the day-by-day record', () => {
  const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const comeback = (over: Partial<Trade> = {}) =>
    trade({
      source: 'shadow',
      live: false,
      side: 'yes',
      priceCents: 20,
      pWin: 0.34,
      note: 'paper comeback | 400s left | chart gives it 34% against an ask of 20c',
      ...over,
    });
  const set = [
    comeback({ at: '2026-12-06T09:00:00Z', pnlCents: 400 }),
    comeback({ at: '2026-12-06T09:30:00Z', pnlCents: -100 }),
    comeback({ at: '2026-12-06T10:00:00Z', pnlCents: null, settledAt: null, result: null }),
    comeback({
      at: '2026-12-07T01:00:00Z',
      live: true,
      source: 'bot',
      note: 'comeback | 300s left | chart gives it 40% against an ask of 25c',
      pWin: 0.4,
      pnlCents: 300,
    }),
    trade({ at: '2026-12-06T08:00:00Z', pnlCents: 25 }),
    trade({ at: '2026-12-07T02:00:00Z', pnlCents: -50 }),
    trade({
      at: '2026-12-07T03:00:00Z',
      source: 'shadow',
      live: false,
      note: 'paper chart rule | x',
      pnlCents: 10,
    }),
  ];

  it('lists comeback entries newest first, paper and real', () => {
    const list = comebackTrades(set);
    expect(list.map((t) => t.at)).toEqual([
      '2026-12-07T01:00:00Z',
      '2026-12-06T10:00:00Z',
      '2026-12-06T09:30:00Z',
      '2026-12-06T09:00:00Z',
    ]);
  });

  it('scores the idea against the win rate the chart predicted', () => {
    const r = comebackRecord(set);
    expect(r).toMatchObject({ trades: 4, settled: 3, wins: 2, pnlCents: 600, live: 1 });
    expect(r.winRate).toBeCloseTo(2 / 3);
    expect(r.expectedWinRate).toBeCloseTo((0.34 * 3 + 0.4) / 4);
  });

  it('tallies each day for real trades, paper trades and the comeback idea', () => {
    const rows = dailyRecord(set, utcDay);
    expect(rows.map((r) => r.day)).toEqual(['2026-12-07', '2026-12-06']);
    expect(rows[1].real).toEqual({ trades: 1, wins: 1, pnlCents: 25 });
    expect(rows[1].paper).toEqual({ trades: 2, wins: 1, pnlCents: 300 });
    expect(rows[1].comeback).toMatchObject({ trades: 2, wins: 1, pnlCents: 300 });
    expect(rows[1].comeback.expectedWins).toBeCloseTo(0.68);
    expect(rows[0].real).toEqual({ trades: 2, wins: 1, pnlCents: 250 });
    expect(rows[0].paper).toEqual({ trades: 1, wins: 1, pnlCents: 10 });
  });
});
