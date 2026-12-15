import type { SupabaseClient } from '@supabase/supabase-js';
import {
  bigNflTrade,
  calibration,
  COMBO_MIN_EDGE,
  followRecord,
  GAME_SERIES,
  nflBoard,
  PROP_SERIES,
  type KMarket,
  type KTrade,
  type NflBoard,
  type TradeRow,
} from './kalshirust-nfl';

const KALSHI = `${process.env.KALSHI_PUBLIC_HOST ?? 'https://api.elections.kalshi.com'}/trade-api/v2`;
const NFLVERSE = 'https://github.com/nflverse/nflverse-data/releases/download';
const DATA_TTL_MS = 6 * 3_600_000;
const PICKS_EVERY_MS = 10 * 60_000;
const TRADE_PAGES = 40;
const SETTLE_BATCH = 100;
const POPULAR = 30;
/** The paper stake the popular-combos table prices: what a $100 bet makes if it lands. */
export const STAKE = 100;

const files = new Map<string, { at: number; text: string }>();

async function nflverse(path: string): Promise<string> {
  const hit = files.get(path);
  if (hit && Date.now() - hit.at < DATA_TTL_MS) return hit.text;
  const res = await fetch(`${NFLVERSE}/${path}`, { cache: 'no-store' });
  if (!res.ok) {
    if (hit) return hit.text;
    throw new Error(`nflverse ${path} answered ${res.status}`);
  }
  const text = await res.text();
  files.set(path, { at: Date.now(), text });
  return text;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function kalshi<T>(path: string): Promise<T> {
  let res = await fetch(`${KALSHI}${path}`, { cache: 'no-store' });
  for (let retry = 1; res.status === 429 && retry <= 3; retry++) {
    await sleep(1000 * retry);
    res = await fetch(`${KALSHI}${path}`, { cache: 'no-store' });
  }
  if (!res.ok) throw new Error(`Kalshi answered ${res.status} for ${path.split('?')[0]}`);
  return (await res.json()) as T;
}

async function openMarkets(series: string): Promise<KMarket[]> {
  const out: KMarket[] = [];
  let cursor = '';
  for (let page = 0; page < 10; page++) {
    const body = await kalshi<{ markets?: KMarket[]; cursor?: string }>(
      `/markets?series_ticker=${series}&status=open&limit=1000${cursor ? `&cursor=${cursor}` : ''}`,
    );
    out.push(...(body.markets ?? []));
    cursor = body.cursor ?? '';
    if (!cursor) break;
  }
  return out;
}

export async function liveBoard(now = Date.now()): Promise<NflBoard> {
  const d = new Date(now);
  const season = d.getUTCMonth() >= 2 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  const series = [...Object.keys(PROP_SERIES), ...GAME_SERIES];
  const [scheduleCsv, statsCsv, injuriesCsv, ...lists] = await Promise.all([
    nflverse('schedules/games.csv'),
    nflverse(`stats_player/stats_player_week_${season}.csv`),
    nflverse(`injuries/injuries_${season}.csv`).catch(() => ''),
    ...series.map(openMarkets),
  ]);
  const markets = Object.fromEntries(series.map((s, i) => [s, lists[i]]));
  return nflBoard({ season, markets, scheduleCsv, statsCsv, injuriesCsv, now });
}

type MarketResult = {
  ticker: string;
  title: string;
  status: string;
  result: string;
  volume_fp?: string;
  last_price_dollars?: string;
  yes_ask_dollars?: string;
  close_time?: string;
  mve_selected_legs?: { market_ticker: string; side: string }[];
};

async function marketsByTicker(tickers: string[]): Promise<MarketResult[]> {
  const out: MarketResult[] = [];
  for (let i = 0; i < tickers.length; i += SETTLE_BATCH) {
    const body = await kalshi<{ markets?: MarketResult[] }>(
      `/markets?tickers=${tickers.slice(i, i + SETTLE_BATCH).map(encodeURIComponent).join(',')}&limit=${SETTLE_BATCH}`,
    );
    out.push(...(body.markets ?? []));
  }
  return out;
}

const settledResult = (m: MarketResult) => (m.result === 'yes' || m.result === 'no' ? m.result : null);

/** Large NFL trades since the last run, newest first from Kalshi's public feed. */
async function ingestTrades(db: SupabaseClient, since: string | null, now: number) {
  const minTs = Math.floor((since ? Date.parse(since) : now - 60_000) / 1000);
  const rows: TradeRow[] = [];
  const combos = new Map<string, string>();
  let newest: string | null = null;
  let cursor = '';
  let complete = false;
  for (let page = 0; page < TRADE_PAGES; page++) {
    if (page) await sleep(150);
    const body = await kalshi<{ trades?: KTrade[]; cursor?: string }>(
      `/markets/trades?limit=1000&min_ts=${minTs}${cursor ? `&cursor=${cursor}` : ''}`,
    ).catch(() => null);
    if (!body) break;
    const trades = body.trades ?? [];
    if (!newest && trades[0]) newest = trades[0].created_time;
    for (const t of trades) {
      const row = bigNflTrade(t);
      if (row) rows.push(row);
      if (t.ticker.startsWith('KXMVE') && !combos.has(t.ticker)) combos.set(t.ticker, t.created_time);
    }
    cursor = body.cursor ?? '';
    if (!cursor || !trades.length) {
      complete = true;
      break;
    }
  }
  if (rows.length) {
    const titles = new Map((await marketsByTicker([...new Set(rows.map((r) => r.ticker))])).map((m) => [m.ticker, m.title]));
    const { error } = await db
      .from('kalshirust_nfl_trades')
      .upsert(rows.map((r) => ({ ...r, title: titles.get(r.ticker) ?? null })), { onConflict: 'trade_id', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  if (combos.size) await saveComboMarkets(db, await marketsByTicker([...combos.keys()]), combos);
  return { newest: newest ?? since, added: rows.length, complete };
}

const num = (s: string | undefined) => (s === undefined || s === '' || !Number.isFinite(Number(s)) ? null : Number(s));

/** Combo markets with at least one NFL leg, with Kalshi's running volume and price. */
async function saveComboMarkets(db: SupabaseClient, markets: MarketResult[], lastTrade?: Map<string, string>) {
  const rows = markets
    .filter((m) => (m.mve_selected_legs ?? []).some((l) => l.market_ticker.startsWith('KXNFL')))
    .map((m) => ({
      ticker: m.ticker,
      title: m.title,
      legs: (m.mve_selected_legs ?? []).map((l) => ({ ticker: l.market_ticker, side: l.side })),
      n_legs: (m.mve_selected_legs ?? []).length,
      volume: num(m.volume_fp) ?? 0,
      last_price: num(m.last_price_dollars),
      yes_ask: num(m.yes_ask_dollars),
      close_time: m.close_time ?? null,
      ...(lastTrade?.get(m.ticker) ? { last_trade: lastTrade.get(m.ticker) } : {}),
      ...(settledResult(m) ? { result: settledResult(m) } : {}),
    }));
  if (!rows.length) return;
  const { error } = await db.from('kalshirust_nfl_combo_markets').upsert(rows, { onConflict: 'ticker' });
  if (error) throw new Error(error.message);
}

async function snapshotPicks(db: SupabaseClient, now: number) {
  const board = await liveBoard(now);
  const rated = new Date(now).toISOString();
  const legs = board.allLegs ?? board.legs;
  if (legs.length) {
    const { error } = await db.from('kalshirust_nfl_picks').upsert(
      legs.map((l) => ({
        ticker: l.ticker,
        game_id: l.gameId,
        game: l.game,
        kickoff: l.kickoff,
        kind: l.kind,
        label: l.label,
        team: l.team || null,
        ask: l.ask,
        p: l.p,
        edge: l.edge,
        rated_at: rated,
      })),
      { onConflict: 'ticker' },
    );
    if (error) throw new Error(error.message);
  }
  if (board.week != null && board.ladder.length) {
    const ids = board.ladder.map((c) => `${board.season}-${board.week}-${c.legs.length}`);
    const { data: frozen } = await db.from('kalshirust_nfl_combos').select('id,first_kickoff').in('id', ids);
    const locked = new Set((frozen ?? []).filter((r) => Date.parse(r.first_kickoff as string) <= now).map((r) => r.id as string));
    const rows = board.ladder
      .map((c, i) => ({
        id: ids[i],
        week: board.week!,
        n_legs: c.legs.length,
        legs: c.legs.map((l) => l.ticker),
        labels: c.legs.map((l) => `${l.game}: ${l.label}`),
        first_kickoff: c.legs.reduce((a, l) => (l.kickoff < a ? l.kickoff : a), c.legs[0].kickoff),
        chance: c.chance,
        price: c.price,
        made_at: rated,
      }))
      .filter((r) => !locked.has(r.id));
    if (rows.length) {
      const { error } = await db.from('kalshirust_nfl_combos').upsert(rows, { onConflict: 'id' });
      if (error) throw new Error(error.message);
    }
  }
  return legs.length;
}

async function settle(db: SupabaseClient, now: number) {
  const iso = (ms: number) => new Date(ms).toISOString();
  const [picks, trades] = await Promise.all([
    db.from('kalshirust_nfl_picks').select('ticker').is('result', null).lt('kickoff', iso(now - 3 * 3_600_000)).limit(500),
    db.from('kalshirust_nfl_trades').select('ticker').is('result', null).lt('ts', iso(now - 30 * 60_000)).limit(2000),
  ]);
  const tickers = [...new Set([...(picks.data ?? []), ...(trades.data ?? [])].map((r) => r.ticker as string))];
  let settled = 0;
  if (tickers.length) {
    const done = (await marketsByTicker(tickers)).filter(settledResult);
    for (const result of ['yes', 'no']) {
      const ts = done.filter((m) => m.result === result).map((m) => m.ticker);
      if (!ts.length) continue;
      const at = iso(now);
      await db.from('kalshirust_nfl_picks').update({ result, settled_at: at }).in('ticker', ts).is('result', null);
      await db.from('kalshirust_nfl_trades').update({ result, settled_at: at }).in('ticker', ts).is('result', null);
      settled += ts.length;
    }
  }
  const { data: openCombos } = await db
    .from('kalshirust_nfl_combo_markets')
    .select('ticker')
    .is('result', null)
    .order('volume', { ascending: false })
    .limit(300);
  if (openCombos?.length) await saveComboMarkets(db, await marketsByTicker(openCombos.map((r) => r.ticker as string)));
  const { data: combos } = await db.from('kalshirust_nfl_combos').select('id,legs').is('won', null).lt('first_kickoff', iso(now));
  for (const c of combos ?? []) {
    const legs = c.legs as string[];
    const { data: res } = await db.from('kalshirust_nfl_picks').select('ticker,result').in('ticker', legs);
    const results = new Map((res ?? []).map((r) => [r.ticker as string, r.result as string | null]));
    if (legs.some((t) => results.get(t) === 'no')) {
      await db.from('kalshirust_nfl_combos').update({ won: false, settled_at: iso(now) }).eq('id', c.id);
    } else if (legs.every((t) => results.get(t) === 'yes')) {
      await db.from('kalshirust_nfl_combos').update({ won: true, settled_at: iso(now) }).eq('id', c.id);
    }
  }
  return settled;
}

/** One cron run: record new large NFL trades, refresh our pre-kickoff ratings every 10 minutes, score settled markets. */
export async function runTick(db: SupabaseClient, now = Date.now()) {
  const { data: state } = await db.from('kalshirust_nfl_state').select('*').eq('id', 1).maybeSingle();
  const trades = await ingestTrades(db, (state?.trades_since as string | null) ?? null, now);
  const picksDue = !state?.picks_at || now - Date.parse(state.picks_at as string) >= PICKS_EVERY_MS;
  const picks = picksDue ? await snapshotPicks(db, now) : null;
  const settled = await settle(db, now);
  await db.from('kalshirust_nfl_state').upsert({
    id: 1,
    trades_since: trades.newest,
    picks_at: picksDue ? new Date(now).toISOString() : state?.picks_at ?? null,
    gaps: (state?.gaps as number | undefined ?? 0) + (trades.complete ? 0 : 1),
  });
  return { trades: trades.added, complete: trades.complete, picks, settled };
}

type PickRow = { ticker: string; game: string; label: string; kickoff: string; ask: number; p: number; edge: number; result: string | null };
type ComboRowDb = { id: string; week: number; n_legs: number; labels: string[]; first_kickoff: string; chance: number; price: number; won: boolean | null };

export type PopularCombo = {
  ticker: string;
  title: string | null;
  legs: { ticker: string; side: string; label: string | null; p: number | null; result: string | null }[];
  volume: number;
  price: number | null;
  closeTime: string | null;
  result: string | null;
  chance: number | null;
  ifWins: number | null;
  expected: number | null;
};

export type NflRecord = {
  asOf: string;
  trades: (TradeRow & { title: string | null })[];
  follow: ReturnType<typeof followRecord>;
  followByPrice: { label: string; record: ReturnType<typeof followRecord> }[];
  value: ReturnType<typeof followRecord>;
  allLegs: ReturnType<typeof followRecord>;
  calibration: ReturnType<typeof calibration>;
  combos: ComboRowDb[];
  popular: PopularCombo[];
  settledPicks: PickRow[];
  since: string | null;
  gaps: number;
};

export async function nflRecord(db: SupabaseClient, now = Date.now()): Promise<NflRecord> {
  const weekAgo = new Date(now - 7 * 86_400_000).toISOString();
  const [trades, settledTrades, picks, combos, state] = await Promise.all([
    db.from('kalshirust_nfl_trades').select('*').order('ts', { ascending: false }).limit(100),
    db.from('kalshirust_nfl_trades').select('side,price,result').not('result', 'is', null).gte('ts', weekAgo).limit(20000),
    db.from('kalshirust_nfl_picks').select('ticker,game,label,kickoff,ask,p,edge,result').not('result', 'is', null).order('kickoff', { ascending: false }).limit(5000),
    db.from('kalshirust_nfl_combos').select('id,week,n_legs,labels,first_kickoff,chance,price,won').order('first_kickoff', { ascending: false }).order('n_legs').limit(60),
    db.from('kalshirust_nfl_state').select('trades_since,gaps').eq('id', 1).maybeSingle(),
  ]);
  const { data: popularRows } = await db
    .from('kalshirust_nfl_combo_markets')
    .select('*')
    .order('volume', { ascending: false })
    .limit(POPULAR);
  const pr = (popularRows ?? []) as {
    ticker: string;
    title: string | null;
    legs: { ticker: string; side: string }[];
    volume: number;
    last_price: number | null;
    yes_ask: number | null;
    close_time: string | null;
    result: string | null;
  }[];
  const legTickers = [...new Set(pr.flatMap((r) => r.legs.map((l) => l.ticker)))];
  const rated = new Map<string, { label: string; p: number; result: string | null }>();
  for (let i = 0; i < legTickers.length; i += 300) {
    const { data } = await db.from('kalshirust_nfl_picks').select('ticker,label,p,result').in('ticker', legTickers.slice(i, i + 300));
    for (const r of data ?? []) rated.set(r.ticker as string, { label: r.label as string, p: r.p as number, result: r.result as string | null });
  }
  const popular: PopularCombo[] = pr.map((r) => {
    const legs = r.legs.map((l) => {
      const x = rated.get(l.ticker);
      return { ticker: l.ticker, side: l.side, label: x?.label ?? null, p: x ? (l.side === 'no' ? 1 - x.p : x.p) : null, result: x?.result ?? null };
    });
    const price = r.result == null && r.yes_ask != null && r.yes_ask > 0 && r.yes_ask < 1 ? r.yes_ask : r.last_price;
    const chance = legs.every((l) => l.p != null) ? legs.reduce((a, l) => a * (l.p as number), 1) : null;
    return {
      ticker: r.ticker,
      title: r.title,
      legs,
      volume: r.volume,
      price,
      closeTime: r.close_time,
      result: r.result,
      chance,
      ifWins: price ? STAKE * (1 / price - 1) : null,
      expected: price && chance != null ? STAKE * (chance / price - 1) : null,
    };
  });
  const st = (settledTrades.data ?? []) as { side: string; price: number; result: string }[];
  const pk = (picks.data ?? []) as PickRow[];
  const asBets = (rows: PickRow[]) => rows.map((r) => ({ side: 'yes', price: r.ask, result: r.result }));
  const bands: [string, number, number][] = [
    ['Under 30¢', 0, 0.3],
    ['30-70¢', 0.3, 0.7],
    ['70¢ and up', 0.7, 1.01],
  ];
  return {
    asOf: new Date(now).toISOString(),
    trades: (trades.data ?? []) as (TradeRow & { title: string | null })[],
    follow: followRecord(st),
    followByPrice: bands.map(([label, lo, hi]) => ({ label, record: followRecord(st.filter((t) => t.price >= lo && t.price < hi)) })),
    value: followRecord(asBets(pk.filter((r) => r.edge >= COMBO_MIN_EDGE))),
    allLegs: followRecord(asBets(pk)),
    calibration: calibration(pk),
    combos: (combos.data ?? []) as ComboRowDb[],
    popular,
    settledPicks: pk.slice(0, 50),
    since: (state.data?.trades_since as string | null) ?? null,
    gaps: (state.data?.gaps as number | undefined) ?? 0,
  };
}
