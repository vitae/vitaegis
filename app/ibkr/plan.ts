/* ═══════════════════════════════════════════════════════════════════════════════
   VITAEGIS - IBKR, the plan
   The words and tables behind /ibkr while it is a design: the sample HUD's
   numbers, the data sources, the Supabase tables, the gates and the roadmap.
   Nothing here is live. When the VPS starts writing to Supabase, the HUD half of
   this file is replaced by queries; the plan half stays as the page's record.
   ═══════════════════════════════════════════════════════════════════════════════ */

export type Health = 'up' | 'down' | 'idle';

export const services: Array<{ name: string; where: string; health: Health; note: string }> = [
  { name: 'IB Gateway', where: 'VPS', health: 'down', note: 'not installed' },
  { name: 'executor', where: 'VPS', health: 'down', note: 'not built' },
  { name: 'Hermes', where: 'VPS', health: 'idle', note: 'running, no IBKR brief yet' },
  { name: 'TradingAgents', where: 'VPS', health: 'down', note: 'not installed' },
  { name: 'Supabase', where: 'cloud', health: 'idle', note: 'project up, no ibkr_ tables' },
];

/** The sample account the HUD is drawn with: an IBKR paper account started at $10,000. */
export const sampleAccount = {
  start: 10_000,
  value: 10_412.6,
  today: 23.4,
  week: 61.85,
  won: 41,
  lost: 13,
  biggestLoss: -118,
  drawdown: -2.1,
  dailyStop: -200,
  riskOpen: 232,
  riskCap: 1_000,
};

export type Verdict = 'ENTER' | 'SKIP' | 'WATCH';

export interface Candidate {
  ticker: string;
  trend: string;
  structure: string;
  expiry: string;
  price: string;
  maxLoss: number;
  /** The options market's own odds that the trade finishes a winner, in percent. */
  market: number;
  /** Our model's odds, in percent, after fees. */
  model: number;
  verdict: Verdict;
  why: string;
}

export const sampleCandidates: Candidate[] = [
  {
    ticker: 'SPY',
    trend: 'up, 20d > 50d, above VWAP',
    structure: 'bull put 760/758',
    expiry: 'Dec 19',
    price: '0.42 cr',
    maxLoss: 158,
    market: 74,
    model: 81,
    verdict: 'ENTER',
    why: 'edge 7 pts > 5 pt bar; no CPI/FOMC before expiry',
  },
  {
    ticker: 'QQQ',
    trend: 'up, weakening',
    structure: 'bull put 735/733',
    expiry: 'Dec 19',
    price: '0.40 cr',
    maxLoss: 160,
    market: 76,
    model: 78,
    verdict: 'SKIP',
    why: 'edge 2 pts, under the bar',
  },
  {
    ticker: 'NVDA',
    trend: 'up, 3 days of gains',
    structure: 'call debit 165/170',
    expiry: 'Jan 16',
    price: '1.90 db',
    maxLoss: 190,
    market: 41,
    model: 44,
    verdict: 'SKIP',
    why: 'earnings inside the window: blocked',
  },
  {
    ticker: 'IWM',
    trend: 'down, below 50d',
    structure: 'bear call 255/257',
    expiry: 'Dec 26',
    price: '0.45 cr',
    maxLoss: 155,
    market: 72,
    model: 77,
    verdict: 'WATCH',
    why: 'edge 5 pts, waits for the 10:30 ET re-check',
  },
];

export const samplePositions = [
  {
    ticker: 'SPY',
    structure: 'bull put 750/748',
    opened: 'Dec 8',
    expiry: 'Dec 19',
    credit: 44,
    now: 17,
    pnl: 27,
    maxLoss: 156,
    delta: 0.09,
    exit: 'take 50% at $22, stop at 2x credit',
  },
  {
    ticker: 'XLF',
    structure: 'bull put 52/51',
    opened: 'Dec 9',
    expiry: 'Dec 26',
    credit: 24,
    now: 30,
    pnl: -6,
    maxLoss: 76,
    delta: 0.21,
    exit: 'stop at $48 debit or a close under 52.40',
  },
];

export const sampleAgents = [
  {
    who: 'TradingAgents',
    on: 'SPY',
    says: 'BUY, bull put fits',
    detail: 'Bull and bear researchers agree the trend holds; risk team caps size at 1 spread.',
  },
  {
    who: 'TradingAgents',
    on: 'NVDA',
    says: 'HOLD',
    detail: 'Bear case wins on the earnings date; the executor would block it anyway.',
  },
  {
    who: 'Hermes',
    on: 'nightly review',
    says: 'no change',
    detail:
      '54 paper trades: model 76% won vs market 71% implied; range of the edge still crosses zero, keep paper.',
  },
];

export const sampleScoreboard = [
  { bucket: 'market says 60-70%', trades: 9, market: 65, won: 67 },
  { bucket: 'market says 70-80%', trades: 31, market: 74, won: 77 },
  { bucket: 'market says 80-90%', trades: 14, market: 84, won: 86 },
];

/* ─── The plan ───────────────────────────────────────────────────────────────── */

export const reuse = [
  {
    file: 'lib/stocks.ts',
    keep: 'Nasdaq daily closes with the Yahoo fallback, 5 years deep, never throws.',
    use: 'Free daily history for the trend reads and a second price to check IBKR against.',
  },
  {
    file: 'lib/stocks-live.ts',
    keep: 'Nasdaq last sale for many tickers in one request while the market is open.',
    use: 'A cross-check on the HUD when IB Gateway is down.',
  },
  {
    file: 'lib/stocks-options.ts',
    keep: 'Monthly expiry dates, breakeven moves, rolling returns and how often a move happened.',
    use: 'The base rate the first model starts from, and the breakeven maths, with tests already written.',
  },
  {
    file: 'lib/stocks-plays.ts',
    keep: 'Nasdaq option chain parser for one expiry.',
    use: 'Keep as a free backup chain. IBKR replaces it for anything that trades.',
  },
  {
    file: 'app/stocks/TvChart.tsx',
    keep: 'TradingView chart in the brand colors, loaded lazily.',
    use: 'The chart beside each candidate and open position.',
  },
  {
    file: 'stocks.module.css, Prompt.tsx',
    keep: 'The terminal look this page already wears.',
    use: 'Shared as is.',
  },
];

export const stocksLimits = [
  'It saves nothing. Prices are fetched, shown and forgotten, so the page can never score its own calls.',
  'Nasdaq and Yahoo are unofficial endpoints with no contract; they can change or block without notice.',
  'No implied volatility, no greeks, no open interest, no intraday history, and only the next monthly expiry.',
  'The "paid before" column counts every past month alike. A calm year and a wild year weigh the same, so it overstates or understates the odds depending on today\'s volatility.',
  'The paper portfolios are hand-edited rows in data.ts, not orders, so fills and fees are never real.',
];

export interface Source {
  name: string;
  gives: string;
  cost: string;
  role: 'core' | 'add' | 'later';
}

export const sources: Source[] = [
  {
    name: 'IBKR market data (via IB Gateway)',
    gives:
      'Real-time stock and option quotes, chains, IBKR-computed greeks and IV, historical bars, your fills and positions.',
    cost: 'OPRA options $1.50/mo; US stock bundle about $10/mo, waived above a commission level. Same subscriptions as TWS.',
    role: 'core',
  },
  {
    name: 'Cboe',
    gives: 'VIX and VIX term structure history, daily put/call ratios, options volume by class.',
    cost: 'Free on cboe.com (daily files).',
    role: 'core',
  },
  {
    name: 'FRED (St. Louis Fed)',
    gives: 'Treasury yields, rates, credit spreads, the macro series every trend model leans on.',
    cost: 'Free with an API key.',
    role: 'core',
  },
  {
    name: 'Economic calendar (BLS, BEA, Federal Reserve)',
    gives: 'CPI, jobs, GDP and FOMC dates: the days a trend breaks and no trade is opened.',
    cost: 'Free, published a year ahead.',
    role: 'core',
  },
  {
    name: 'Earnings dates (Nasdaq calendar; IBKR Wall Street Horizon add-on)',
    gives: 'Which stocks report before an option expires, so the executor can block them.',
    cost: 'Nasdaq free; the IBKR add-on has a small monthly fee.',
    role: 'core',
  },
  {
    name: 'SEC EDGAR',
    gives: 'Filings, 8-K events and Form 4 insider buys and sells, straight from the regulator.',
    cost: 'Free API; needs a contact User-Agent, 10 requests a second.',
    role: 'add',
  },
  {
    name: 'FINRA short interest and CFTC Commitments of Traders',
    gives: 'Short interest twice a month; futures positioning by trader type every week.',
    cost: 'Free.',
    role: 'add',
  },
  {
    name: 'Nasdaq and Yahoo (already on /stocks)',
    gives: 'Daily closes 5 years back and a free option chain for a second opinion.',
    cost: 'Free, unofficial.',
    role: 'add',
  },
  {
    name: 'ThetaData',
    gives: 'Years of option trades, quotes and greeks: what the paper record is too short to test.',
    cost: 'Free tier; $40, $80 or $160/mo for options.',
    role: 'later',
  },
  {
    name: 'ORATS',
    gives: 'Clean end-of-day option history back to 2007, IV surfaces, earnings-move history.',
    cost: 'Delayed Data API $199/mo.',
    role: 'later',
  },
  {
    name: 'Massive (formerly Polygon.io)',
    gives: 'Stocks and options REST and websockets, chains with greeks.',
    cost: 'Options end-of-day free; paid options plans from $29/mo.',
    role: 'later',
  },
  {
    name: 'Unusual Whales API',
    gives: 'Options flow, dark pool prints, congressional trades.',
    cost: 'Priced on their site; test whether it adds anything before paying.',
    role: 'later',
  },
  {
    name: 'Tauric API (TradingAgents data)',
    gives: 'News, fundamentals, filings and macro feeds that TradingAgents reads by default.',
    cost: 'Needs a Tauric key; check their price.',
    role: 'later',
  },
];

export const tables = [
  {
    name: 'ibkr_bars_1m',
    holds:
      'One-minute bars for the watchlist (about 20 tickers), written once a minute in one batch.',
  },
  {
    name: 'ibkr_chain_snaps',
    holds:
      'Every 5 minutes: bid, ask, IV, delta, open interest and volume for the strikes we might trade (near the money, next 3 expiries).',
  },
  {
    name: 'ibkr_signals',
    holds:
      'Each candidate the scan priced: ticker, structure, market odds, model odds, edge, ENTER/SKIP and every reason.',
  },
  {
    name: 'ibkr_agent_runs',
    holds: 'TradingAgents and Hermes verdicts with their text, tied to the signal they reviewed.',
  },
  {
    name: 'ibkr_orders',
    holds:
      'Every order the executor sent: legs, limit, IBKR order id, status, fills, fees. Paper and live in one table, a column apart.',
  },
  {
    name: 'ibkr_positions',
    holds: 'Open spreads every minute: mark, greeks, P&L, distance to the exit and stop.',
  },
  {
    name: 'ibkr_account',
    holds:
      'Heartbeat every 10 s: net liquidation, buying power, day P&L, gateway and executor health.',
  },
  {
    name: 'ibkr_config',
    holds:
      'Mode (OFF / SHADOW / PAPER / LIVE), stops, caps, watchlist, shown_since. The only table the HUD may write.',
  },
];

export const gates = [
  {
    step: 'Shadow',
    bar: 'The scan prices trades and writes them to Supabase; nothing is sent to IBKR. 4 weeks.',
    pass: 'Model beats the market odds in at least 2 of 3 buckets, scored on weeks it was not tuned on.',
  },
  {
    step: 'Paper',
    bar: 'Real orders on the IBKR paper account with real quotes. 100+ trades, at least 6 weeks.',
    pass: 'Profit after fees, low end of the daily P&L range above zero, no week worse than the daily stop x3.',
  },
  {
    step: 'Live, small',
    bar: 'Your typed OK. One spread at a time, $100 max loss per trade, $100 daily stop.',
    pass: '50 live trades inside the paper range. Fills within 2 cents of paper on average.',
  },
  {
    step: 'Live, sized',
    bar: 'Your typed OK again. Size grows with the account, never past 2% risk per trade.',
    pass: 'Reviewed every month. A losing month sends it back to paper.',
  },
];

export const roadmap = [
  {
    when: 'Week 1',
    what: 'You: open an IBKR paper account, request options level 3 (spreads) on the live account, subscribe OPRA + US stock bundle, turn on market data sharing with paper. Me: Supabase tables and the read-only HUD on this page.',
  },
  {
    when: 'Week 1-2',
    what: 'IB Gateway in Docker on the VPS with IBC for the daily restart, bound to localhost only. A collector writes bars, chains and the heartbeat. The HUD lights up with real quotes.',
  },
  {
    when: 'Week 2-3',
    what: 'The scan and the executor (Python, ib_async): trend reads, spread pricing, the market-vs-model edge, every hard limit. Mode SHADOW. Backtest the same rules on ThetaData history.',
  },
  {
    when: 'Week 3-6',
    what: 'TradingAgents as a second opinion on each ENTER; Hermes nightly review, findings on the HUD, tune proposals through a replay gate like the Kalshi pullback one.',
  },
  {
    when: 'Week 6+',
    what: 'PAPER mode if shadow passed. Real money only after the paper gate and your typed OK.',
  },
];

export const limits = [
  'Defined risk only: vertical spreads and iron condors. No naked short options, ever.',
  'Max loss per trade 2% of the account ($200 on $10,000): spreads 1 to 2 dollars wide, one contract.',
  'Daily loss stop: no new trades after the day is down $200 (sized to a $10,000 account).',
  'Total open risk cap: 10% of the account.',
  'No trade with earnings, CPI, jobs or FOMC before its expiry.',
  'Only liquid names: bid-ask under 5% of the price, open interest over 500 on each leg.',
  'Limit orders at the mid, walked one cent at a time, never market orders.',
  'Every position has its exit written down when it opens: take profit at 50% of a credit, stop at 2x the credit or a close through the short strike.',
  'Close or roll everything by 3:30 PM ET on expiry day. No assignment risk carried overnight.',
  'One kill switch in ibkr_config that the executor checks before every order.',
];

export const costs = [
  { item: 'IBKR options data (OPRA)', monthly: '$1.50' },
  { item: 'IBKR US stock bundle', monthly: '~$10, waived with enough commissions' },
  { item: 'IBKR commissions', monthly: 'about $0.65 a contract, 4 contracts a spread round trip' },
  { item: 'VPS (gateway needs ~2 GB RAM)', monthly: '$10-20 if it needs a bigger box' },
  { item: 'LLM calls (TradingAgents + Hermes)', monthly: '$20-60 at ~20 reviews a day' },
  { item: 'Supabase', monthly: '$0 extra on your Medium plan if writes stay batched' },
  { item: 'ThetaData (optional, for backtests)', monthly: '$40-80' },
];
