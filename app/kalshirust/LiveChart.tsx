'use client';

// Bitcoin from Coinbase, tick by tick, laid over Kalshi's 15-minute windows: each window's strike,
// its result, the market's UP price beneath, and a marker at every buy: bot real money green, paper cyan, hand bets magenta.

import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  chartCall,
  dollars,
  minuteVol,
  shortTicker,
  sideLabel,
  signedDollars,
  strikeEstimate,
  WINDOW_SECS,
  type Summary,
  type Trade,
  type WindowPoint,
} from '@/lib/kalshirust';
import { windowCloseMs, type LedgerRow } from '@/lib/kalshirust-patterns';
import {
  botProjection,
  indexVolPerSec,
  projectStrike,
  strikeSummary,
  type StrikeProjection,
} from '@/lib/kalshirust-strike';
import { useCoinbaseTicker } from '../kalshi/useFeeds';
import { latencyStats, type LatencyKey } from '@/lib/latency-probe';
import kalshiStyles from '../kalshi/kalshi.module.css';

const CYAN = '#00ffff';
const GREEN = '#00ff00';
const ORANGE = '#ff8000';
const GHOST = '#c084fc';
import BuyPanel from './BuyPanel';
import { isVps } from './useVpsTrades';
import { liveQuote, useLiveQuote } from './liveQuote';
import { PUSH_STALE_MS, useKalshiBook } from './useKalshiBook';
import {
  cents,
  clock,
  clockSeconds,
  MAGENTA,
  mmss,
  pct,
  signedPct,
  TARGET_YELLOW,
  usd,
} from './ui';

interface Sample {
  t: number;
  p: number;
}

const Q = WINDOW_SECS * 1000;
const INDEX_KEEP = 11_000;
const INDEX_MS = 1_000;
/** While the bot pushes each print, the feed is only read this often, to fill any the pushes missed. */
const INDEX_BACKFILL_MS = 10_000;
/** The bot's last push is not drawn once it is this old. */
const QUOTE_MAX_AGE_MS = 90_000;
const TICKS = 1500;
const RANGES = [
  { label: 'LIVE', minutes: 1 },
  { label: '5M', minutes: 5 },
  { label: '15M', minutes: 15 },
  { label: '30M', minutes: 30 },
  { label: '1 HR', minutes: 60 },
  { label: '3 HR', minutes: 180 },
];
const CANDLES = 'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60';

const W = 1200;
const LEFT = 8;
const RIGHT = W - 84;
const TOP = 70;
const MAIN_BOTTOM = 392;
const QUOTE_TOP = 424;
const QUOTE_BOTTOM = 498;
const H = 524;

const btcLabel = (p: number, wide: boolean) =>
  wide
    ? `$${p.toLocaleString('en-US', { maximumFractionDigits: 0 })}`
    : `${(p / 1000).toFixed(2)}k`;
const arrow = (side: 'yes' | 'no') => (side === 'yes' ? '▲' : '▼');

function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (hi <= lo) return [lo];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

const path = (pts: { x: number; y: number }[]) =>
  pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('');

/** The value of the sample nearest in time, by bisection over a time-sorted list. */
function nearest<T extends { t: number }>(rows: T[], t: number): T | null {
  if (rows.length === 0) return null;
  let lo = 0;
  let hi = rows.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].t < t) lo = mid;
    else hi = mid;
  }
  return Math.abs(rows[lo].t - t) <= Math.abs(rows[hi].t - t) ? rows[lo] : rows[hi];
}

const estimateLabel = (e: { strike: number; sd: number | null }) => {
  const strike = `$${Math.round(e.strike).toLocaleString('en-US')}`;
  if (e.sd == null) return strike;
  return `${strike} (±${e.sd < 1 ? '<$1' : `$${Math.round(e.sd)}`})`;
};

const secondsLeft = (closeMs: number) => Math.max(0, Math.round((closeMs - Date.now()) / 1000));

const Countdown = memo(function Countdown({ closeMs }: { closeMs: number }) {
  const [left, setLeft] = useState(() => secondsLeft(closeMs));
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      setLeft(secondsLeft(closeMs));
      timer = window.setTimeout(tick, 1000 - ((Date.now() + 500) % 1000) + 5);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [closeMs]);
  return (
    <p className={`text-3xl font-semibold tabular-nums ${left <= 90 ? 'text-vitae-yellow' : ''}`}>
      {mmss(left)}
    </p>
  );
});

const Buys = memo(BuyPanel);

/** Everything on the plot that only changes with the scale or once a second. */
const History = memo(function History({
  id,
  line,
  area,
  color,
}: {
  id: string;
  line: string;
  area: string;
  color: string;
}) {
  return (
    <>
      {area && <path d={area} fill={`url(#${id}-wash)`} />}
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </>
  );
});

const markTone = (t: Trade) =>
  t.source === 'manual' ? 'magenta' : t.live ? (isVps(t) ? 'orange' : 'green') : 'cyan';

const markRank = (t: Trade) => (t.source === 'manual' ? 1 : t.live ? (isVps(t) ? 2 : 3) : 0);

export default function LiveChart({
  status: polledStatus,
  ledger,
  trades,
  paperTrades = [],
  vpsTrades = [],
  appBets = [],
  now,
}: {
  status: Summary['status'];
  ledger: LedgerRow[];
  trades: Trade[];
  paperTrades?: Trade[];
  vpsTrades?: Trade[];
  appBets?: {
    ticker: string | null;
    side: 'yes' | 'no';
    count: number | string;
    price_cents: number | string;
    fee_cents: number | string;
    result: 'open' | 'won' | 'lost';
    order_id?: string;
    placed_at?: string;
    settles_at?: string | null;
    pnl_cents?: number | null;
  }[];
  now: number;
}) {
  const id = useId();
  const pushed = useLiveQuote();
  const status =
    pushed &&
    now - pushed.at <= QUOTE_MAX_AGE_MS &&
    !(Date.parse(polledStatus?.created_at ?? '') > Date.parse(pushed.quote.created_at))
      ? pushed.quote
      : polledStatus;
  const svgRef = useRef<SVGSVGElement>(null);
  const feed = useCoinbaseTicker('BTC-USD', TICKS);
  const [minutes, setMinutes] = useState(60);
  const [candles, setCandles] = useState<Sample[]>([]);
  const [live, setLive] = useState<Sample[]>([]);
  const [quotes, setQuotes] = useState<Record<string, WindowPoint[]>>({});
  const [hover, setHover] = useState<number | null>(null);
  const [probe, setProbe] = useState<string | null>(null);
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('latency')) return;
    const labels: [LatencyKey, string][] = [
      ['render', 'tick to pixel'],
      ['exchange', 'Coinbase to browser'],
      ['quote', 'bot quote to browser'],
      ['book', 'book round trip'],
    ];
    const timer = window.setInterval(() => {
      setProbe(
        labels
          .map(([k, name]) => {
            const s = latencyStats(k);
            return s ? `${name}: p50 ${s.p50} ms, p95 ${s.p95} ms (${s.n})` : `${name}: no data`;
          })
          .join('  |  '),
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  const [index, setIndex] = useState<Sample[]>([]);
  const [indexAvg, setIndexAvg] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    let busy = false;
    let readAt = 0;
    const poll = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      const live = liveQuote();
      const pushing = live?.quote.brti_as_of_ms != null && Date.now() - live.at <= PUSH_STALE_MS;
      if (pushing && Date.now() - readAt < INDEX_BACKFILL_MS) return;
      busy = true;
      try {
        const res = await fetch('/api/kalshirust/index', {
          cache: 'no-store',
          signal: AbortSignal.timeout(5_000),
        });
        const body = (await res.json()) as {
          asOf?: number;
          prints?: number[];
          avg?: number | null;
        };
        if (!alive || !res.ok || !body.prints || body.asOf == null) return;
        readAt = Date.now();
        const { asOf, prints } = body;
        if (asOf >= (liveQuote()?.quote.brti_as_of_ms ?? 0)) setIndexAvg(body.avg ?? null);
        const fresh = prints.map((p, i) => ({ t: asOf - (prints.length - 1 - i) * 1000, p }));
        setIndex((rows) => {
          const byT = new Map(rows.map((r) => [r.t, r]));
          for (const s of fresh) byT.set(s.t, s);
          return [...byT.values()].sort((a, b) => a.t - b.t).slice(-INDEX_KEEP);
        });
      } catch {
        /* keep the last prints */
      } finally {
        busy = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), INDEX_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const printAt = pushed?.quote.brti_as_of_ms ?? null;
  const print = pushed?.quote.brti_last ?? null;
  const printAvg = pushed?.quote.brti_avg_60s ?? null;
  useEffect(() => {
    if (printAt == null || print == null) return;
    setIndex((rows) =>
      printAt > (rows[rows.length - 1]?.t ?? 0)
        ? [...rows, { t: printAt, p: print }].slice(-INDEX_KEEP)
        : rows,
    );
    setIndexAvg(printAvg);
  }, [printAt, print, printAvg]);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch(CANDLES)
        .then((res) => (res.ok ? res.json() : []))
        .then((rows: number[][]) => {
          if (cancelled || !Array.isArray(rows)) return;
          setCandles(
            rows
              .map((r) => ({ t: (r[0] + 60) * 1000, p: r[4] }))
              .filter((s) => Number.isFinite(s.t) && Number.isFinite(s.p))
              .sort((a, b) => a.t - b.t),
          );
        })
        .catch(() => undefined);
    void load();
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const price = feed.price;
  useEffect(() => {
    if (price == null) return;
    setLive((rows) => [...rows, { t: now, p: price }].slice(-11_000));
    // One sample a second for the older part of the line; the newest stretch is drawn from every
    // Coinbase trade, in `feed.history`. `price` is read, not watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now]);

  const windowClose = Math.ceil((now + 1) / Q) * Q;
  const span = minutes * 60_000;
  // Ranges shorter than a window follow the live price; longer ones end at the window close.
  const x1 = span < Q ? Math.max(now, feed.history[feed.history.length - 1]?.t ?? 0) : windowClose;
  const x0 = x1 - span;
  const statusClose = status?.close_time ? windowCloseMs(Date.parse(status.close_time)) : null;
  const liveStatus = statusClose === windowClose ? status : null;

  const windows = useMemo(() => {
    const byClose = new Map(ledger.map((r) => [r.closeMs, r]));
    const out: {
      openMs: number;
      closeMs: number;
      fromMs: number;
      toMs: number;
      row: LedgerRow | null;
      current: boolean;
    }[] = [];
    for (let c = Math.floor(x0 / Q) * Q + Q; c - Q < x1; c += Q) {
      out.push({
        openMs: c - Q,
        closeMs: c,
        fromMs: Math.max(c - Q, x0),
        toMs: Math.min(c, x1),
        row: byClose.get(c) ?? null,
        current: c === windowClose,
      });
    }
    return out;
  }, [ledger, x0, x1, windowClose]);

  const currentTicker = liveStatus?.ticker ?? null;
  const book = useKalshiBook(currentTicker);
  const tickers = windows
    .map((w) => (w.current ? currentTicker : (w.row?.ticker ?? null)))
    .filter((t): t is string => t != null);
  const tickerKey = tickers.join(',');
  const refresh = Math.floor(now / 10_000);
  useEffect(() => {
    let cancelled = false;
    for (const ticker of tickerKey ? tickerKey.split(',') : []) {
      if (ticker !== currentTicker && quotes[ticker]) continue;
      fetch(`/api/kalshirust/window?ticker=${encodeURIComponent(ticker)}`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { points: WindowPoint[] } | null) => {
          if (!cancelled && body) setQuotes((q) => ({ ...q, [ticker]: body.points }));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
    // Closed windows load once; the open one reloads every 10 s.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickerKey, currentTicker, refresh]);

  const quoteRows = useMemo(
    () =>
      windows.map((w) => {
        const ticker = w.current ? currentTicker : (w.row?.ticker ?? null);
        return (ticker ? (quotes[ticker] ?? []) : []).filter(
          (p) => p.t >= w.openMs && p.t <= w.closeMs + 5_000,
        );
      }),
    [windows, quotes, currentTicker],
  );

  const ticks = index.length > 1 ? index : feed.history;
  const held = useMemo(() => {
    const base = candles.length
      ? candles
      : quoteRows
          .flat()
          .filter((p) => p.spot != null)
          .map((p) => ({ t: p.t, p: p.spot as number }));
    const firstTick = ticks[0]?.t ?? Infinity;
    const firstLive = Math.min(live[0]?.t ?? Infinity, firstTick);
    const merged = [
      ...base.filter((s) => s.t < firstLive),
      ...live.filter((s) => s.t < firstTick),
      ...ticks,
    ].filter((s) => s.t >= now - span - 2_000);
    const thin = new Map<number, Sample>();
    for (const s of merged) thin.set(s.t < now - Q ? Math.floor(s.t / 15_000) * 15_000 : s.t, s);
    return [...thin.values()].sort((a, b) => a.t - b.t);
  }, [candles, live, ticks, quoteRows, now, span]);
  const series = useMemo(() => held.filter((s) => s.t >= x0 && s.t <= x1), [held, x0, x1]);

  const coinbaseSeries = useMemo(
    () =>
      index.length > 1
        ? feed.history.filter((s) => s.t >= Math.max(x0, index[0].t) && s.t <= x1)
        : [],
    [index, feed.history, x0, x1],
  );

  const indexPrice = index[index.length - 1]?.p ?? null;
  const estimate = useMemo(() => {
    const ticks = feed.history;
    if (index.length < 2 || ticks.length < 2) return null;
    const last = index[index.length - 1];
    const cbAt = (t: number) => {
      let found: number | null = null;
      for (let i = ticks.length - 1; i >= 0; i--) {
        if (ticks[i].t <= t) {
          found = ticks[i].p;
          break;
        }
      }
      return found;
    };
    const gaps: number[] = [];
    for (const s of index.slice(-12)) {
      if (s.t < ticks[0].t) continue;
      const c = cbAt(s.t);
      if (c != null) gaps.push(s.p - c);
    }
    if (gaps.length === 0) return null;
    gaps.sort((a, b) => a - b);
    const offset = gaps[Math.floor(gaps.length / 2)];
    const after = ticks.filter((t) => t.t > last.t).map((t) => ({ t: t.t, p: t.p + offset }));
    const tip = after[after.length - 1] ?? { t: last.t, p: last.p };
    return { offset, line: [{ t: last.t, p: last.p }, ...after], price: tip.p };
  }, [index, feed.history]);
  const shown =
    estimate?.price ??
    indexPrice ??
    price ??
    liveStatus?.spot ??
    series[series.length - 1]?.p ??
    null;
  const prevIndex = index[index.length - 2]?.p ?? null;
  const shownDir = estimate
    ? feed.dir
    : indexPrice != null && prevIndex != null && indexPrice !== prevIndex
      ? indexPrice > prevIndex
        ? 'up'
        : 'down'
      : indexPrice != null
        ? null
        : feed.dir;
  const strike = liveStatus?.strike ?? null;
  const estStrike = strike == null ? strikeEstimate(status, windowClose) : null;
  const target = strike ?? estStrike?.strike ?? null;
  const gap = shown != null && target ? shown - target : null;

  // Pre-listing strike: the live index estimate carried to the boundary with a random-walk band, and
  // in the final minute the bot's own projection of the 60-second average that sets it.
  // Nothing here touches the tick path: it reads state already held and posts after the fact.
  const projections = useRef(new Map<number, StrikeProjection>());
  const loggedTickers = useRef(new Set<string>());
  const [lock, setLock] = useState<{ proj: StrikeProjection; official: number; at: number } | null>(
    null,
  );
  const [lockShown, setLockShown] = useState(false);
  const [forecasts, setForecasts] = useState<ReturnType<typeof strikeSummary>>(null);
  const botNext = strikeEstimate(status, windowClose + Q);
  const nextProj = botNext
    ? botProjection(botNext, windowClose, now)
    : projectStrike({
        anchor: estimate?.price ?? indexPrice,
        volPerSec: indexVolPerSec(index),
        boundaryMs: windowClose,
        nowMs: now,
      });
  if (nextProj) {
    projections.current.set(windowClose, nextProj);
    for (const k of projections.current.keys())
      if (k < windowClose - 3 * Q) projections.current.delete(k);
  }
  const frozenProj = projections.current.get(windowClose - Q) ?? null;
  const pendingProj =
    strike == null && !estStrike && frozenProj && frozenProj.secsLeft <= 5 ? frozenProj : null;

  const loadForecasts = () =>
    fetch('/api/kalshirust/strike-forecast', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          body: { rows?: { projected: number; official: number; sigma: number | null }[] } | null,
        ) => {
          if (body?.rows) setForecasts(strikeSummary(body.rows));
        },
      )
      .catch(() => undefined);
  useEffect(() => {
    void loadForecasts();
  }, []);
  useEffect(() => {
    if (!currentTicker?.startsWith('KXBTC15M-') || strike == null) return;
    const proj = projections.current.get(windowClose - Q);
    if (!proj || proj.secsLeft > 5 || loggedTickers.current.has(currentTicker)) return;
    loggedTickers.current.add(currentTicker);
    setLock({ proj, official: strike, at: Date.now() });
    setLockShown(false);
    window.requestAnimationFrame(() => setLockShown(true));
    fetch('/api/kalshirust/strike-forecast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        ticker: currentTicker,
        projected: proj.mid,
        sigma: proj.sigma,
        lo: proj.lo,
        hi: proj.hi,
        boundaryMs: proj.boundaryMs,
        secsToPost: (Date.now() - proj.boundaryMs) / 1000,
      }),
    })
      .then(() => loadForecasts())
      .catch(() => undefined);
    // Runs once when a window's official strike first shows up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTicker, strike]);
  const lockLive = lock != null && Date.now() - lock.at < 6000;
  const ghost = pendingProj ?? nextProj;
  const ghostMid = ghost?.mid ?? null;
  const up = gap == null ? null : gap >= 0;
  const left = Math.max(0, Math.ceil((windowClose - now) / 1000));
  const upCents = book?.yesAsk ?? liveStatus?.yes_ask_cents ?? null;
  const downCents =
    book?.noAsk ?? (liveStatus?.yes_bid_cents == null ? null : 100 - liveStatus.yes_bid_cents);
  const model = liveStatus?.model_prob ?? null;
  const upBid = book?.yesBid ?? liveStatus?.yes_bid_cents ?? null;
  const downBid =
    book?.noBid ?? (liveStatus?.yes_ask_cents == null ? null : 100 - liveStatus.yes_ask_cents);
  const liveBet = useMemo(() => {
    const open = trades.filter(
      (t) =>
        t.live &&
        t.result == null &&
        t.settledAt == null &&
        t.count != null &&
        t.ticker != null &&
        t.ticker === currentTicker,
    );
    const app = appBets.filter(
      (b) => b.result === 'open' && b.ticker != null && b.ticker === currentTicker,
    );
    if (open.length === 0 && app.length === 0) return null;
    let stake = 0;
    let expected: number | null = 0;
    for (const b of app) {
      const count = Number(b.count);
      const cost = count * Number(b.price_cents) + Number(b.fee_cents);
      stake += cost;
      const bid = b.side === 'yes' ? upBid : downBid;
      const ask = b.side === 'yes' ? upCents : downCents;
      if (expected == null || bid == null || ask == null) expected = null;
      else expected += ((bid + ask) / 200) * count * 100 - cost;
    }
    for (const t of open) {
      const cost = (t.costCents ?? 0) + (t.feeCents ?? 0);
      stake += cost;
      const bid = t.side === 'yes' ? upBid : downBid;
      const ask = t.side === 'yes' ? upCents : downCents;
      if (expected == null || bid == null || ask == null) expected = null;
      else expected += ((bid + ask) / 200) * (t.count as number) * 100 - cost;
    }
    return {
      stake,
      expected: expected == null ? null : Math.round(expected),
      count: open.length + app.length,
    };
  }, [trades, appBets, currentTicker, upBid, downBid, upCents, downCents]);

  const bought = useMemo(
    () =>
      trades.filter(
        (t) => t.live && t.result == null && t.ticker != null && t.ticker === currentTicker,
      ),
    [trades, currentTicker],
  );

  const volTick = Math.floor(now / 5000);
  const vol = useMemo(() => {
    const firstLive = live[0]?.t ?? Infinity;
    return minuteVol([...candles.filter((s) => s.t < firstLive), ...live], volTick * 5000);
    // Re-read every 5 s, not on every sample.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles, volTick]);
  const call = chartCall({
    spot: shown,
    strike,
    secsLeft: left,
    vol,
    upAskCents: upCents,
    downAskCents: downCents,
  });

  // Bets placed by hand in the Kalshi app (the bot lists them every few seconds), as marks at the moment each was
  // bought: magenta, like the HUD's own manual bets. One the HUD already lists as a trade is not drawn twice.
  const appMarks = useMemo<Trade[]>(() => {
    const known = new Set(trades.map((t) => t.orderId).filter(Boolean));
    return appBets.flatMap((b) => {
      if (!b.placed_at || !b.ticker || (b.order_id && known.has(b.order_id))) return [];
      const count = Number(b.count);
      const price = Number(b.price_cents);
      const mark: Trade = {
        id: `app-${b.order_id ?? b.placed_at}`,
        slot: 'other',
        at: b.placed_at,
        ticker: b.ticker,
        source: 'manual',
        mode: null,
        live: true,
        closeTime: b.settles_at ?? null,
        secondsToClose: null,
        enteredAfterOpenSecs: null,
        result:
          b.result === 'open' ? null : (b.result === 'won') === (b.side === 'yes') ? 'yes' : 'no',
        pnlCents: b.pnl_cents ?? null,
        settledAt: b.result === 'open' ? null : (b.settles_at ?? null),
        spot: null,
        strike: null,
        yesBidCents: null,
        yesAskCents: null,
        note: 'Kalshi app bet',
        orderId: b.order_id ?? null,
        side: b.side,
        priceCents: Math.round(price * 10) / 10,
        count: Math.round(count * 100) / 100,
        costCents: Math.round(count * price),
        feeCents: Math.round(Number(b.fee_cents)),
        modelProb: null,
        edgeCents: null,
        pWin: null,
        marketPWin: null,
        evCents: null,
        maxWinCents: null,
      };
      return [mark];
    });
  }, [appBets, trades]);

  const marks = useMemo(() => {
    const inView = (t: Trade) => {
      const at = Date.parse(t.at);
      return t.ticker?.startsWith('KXBTC15M') && at >= x0 && at <= x1;
    };
    return [
      ...paperTrades.filter((t) => !t.live && inView(t)),
      ...trades.filter((t) => (t.source === 'bot' || t.source === 'manual') && inView(t)),
      ...vpsTrades.filter(inView),
      ...appMarks.filter(inView),
    ].sort((x, y) => markRank(x) - markRank(y));
  }, [trades, paperTrades, vpsTrades, appMarks, x0, x1]);

  const bounds = useMemo(() => {
    const strikes = windows
      .map((w) => (w.current ? target : (w.row?.strike ?? null)))
      .filter((s): s is number => s != null);
    let lo = Infinity;
    let hi = -Infinity;
    const see = (p: number) => {
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    };
    for (const s of series) see(s.p);
    for (const s of estimate?.line ?? []) see(s.p);
    for (const s of coinbaseSeries) see(s.p);
    strikes.forEach(see);
    if (ghostMid != null) see(ghostMid);
    if (lo > hi) return null;
    const pad = (hi - lo) * 0.1 || hi * 0.0005 || 1;
    // Whole steps, so that the scale and every path drawn on it hold still while the price moves inside them.
    const step = Math.max(1, 10 ** Math.floor(Math.log10(hi - lo + 2 * pad)) / 10);
    return {
      lo: Math.floor((lo - pad) / step) * step,
      hi: Math.ceil((hi + pad) / step) * step,
    };
  }, [series, coinbaseSeries, estimate, windows, target, ghostMid]);
  const lo = bounds?.lo ?? null;
  const hi = bounds?.hi ?? null;

  const scale = useMemo(() => {
    if (lo == null || hi == null) return null;
    const x = (t: number) => LEFT + ((t - x0) / (x1 - x0)) * (RIGHT - LEFT);
    const y = (p: number) => TOP + (1 - (p - lo) / (hi - lo)) * (MAIN_BOTTOM - TOP);
    const yq = (c: number) => QUOTE_BOTTOM - (c / 100) * (QUOTE_BOTTOM - QUOTE_TOP);
    return { x, y, yq, ticks: niceTicks(lo, hi), lo, hi };
  }, [lo, hi, x0, x1]);

  const past = useMemo(() => {
    if (!scale) return null;
    const pts = series.map((s) => ({ x: scale.x(s.t), y: scale.y(s.p) }));
    const line = path(pts);
    const area =
      pts.length > 1
        ? `${line}L${pts[pts.length - 1].x.toFixed(1)},${MAIN_BOTTOM}L${pts[0].x.toFixed(1)},${MAIN_BOTTOM}Z`
        : '';
    return { line, area };
  }, [scale, series]);

  const view = useMemo(() => {
    if (!scale || !past) return null;
    const draw = (rows: Sample[]) => path(rows.map((s) => ({ x: scale.x(s.t), y: scale.y(s.p) })));
    const tipPoint = estimate?.line[estimate.line.length - 1];
    const tip =
      tipPoint && tipPoint.t <= x1 ? { x: scale.x(tipPoint.t), y: scale.y(tipPoint.p) } : null;
    return {
      ...scale,
      ...past,
      tip,
      estimateLine: estimate ? draw(estimate.line.filter((s) => s.t <= x1)) : '',
      coinbaseLine: draw(coinbaseSeries),
    };
  }, [scale, past, estimate, coinbaseSeries, x1]);

  const pick = (clientX: number) => {
    if (!svgRef.current) return;
    const box = svgRef.current.getBoundingClientRect();
    const px = ((clientX - box.left) / box.width) * W;
    const t = x0 + ((px - LEFT) / (RIGHT - LEFT)) * (x1 - x0);
    setHover(t < x0 || t > x1 ? null : t);
  };

  const hovered = useMemo(() => {
    if (hover == null || !view) return null;
    const sample = nearest(series, hover);
    const index = windows.findIndex((w) => hover >= w.openMs && hover <= w.closeMs);
    const win = index === -1 ? null : windows[index];
    const quote = index === -1 ? null : nearest(quoteRows[index], hover);
    const winStrike = win ? (win.current ? strike : (win.row?.strike ?? null)) : null;
    const threshold = ((x1 - x0) / (RIGHT - LEFT)) * 14;
    const trade =
      [...marks]
        .map((t) => ({ t, d: Math.abs(Date.parse(t.at) - hover) }))
        .filter((m) => m.d <= threshold)
        .sort((a, b) => a.d - b.d)[0]?.t ?? null;
    return { sample, win, quote, winStrike, trade };
  }, [hover, view, series, windows, quoteRows, strike, marks, x0, x1]);

  // The price beside the open window's strike, sampled once a second to keep the backdrop still between ticks.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const nowPrice = useMemo(() => (Number.isFinite(now) ? shownRef.current : null), [now]);
  const estText = estStrike ? estimateLabel(estStrike) : null;
  const backdrop = useMemo(
    () =>
      scale && (
        <>
          {windows.map((w, i) => {
            const bx = scale.x(w.fromMs);
            const bandWidth = scale.x(w.toMs) - bx;
            const traded = (w.row?.trades.length ?? 0) > 0;
            const outcome = w.row?.outcome ?? null;
            const label = w.current ? 'LIVE' : (outcome ?? (w.row ? '—' : ''));
            const wide = bandWidth >= 170;
            const winStrike = w.current ? strike : (w.row?.strike ?? null);
            const winPrice = w.current ? nowPrice : (w.row?.settled ?? null);
            const realSides = [...new Set((w.row?.trades ?? []).map((t) => t.side))].filter(
              (x): x is 'yes' | 'no' => x != null,
            );
            const paperSides = [...new Set((w.row?.paper ?? []).map((t) => t.side))].filter(
              (x): x is 'yes' | 'no' => x != null,
            );
            const betSides = realSides.length ? realSides : paperSides;
            const betText = betSides.length
              ? betSides
                  .map((x) => `${arrow(x)}${wide ? (x === 'yes' ? ' UP' : ' DOWN') : ''}`)
                  .join(' ')
              : wide
                ? 'No bet'
                : '—';
            const tagColor = w.current
              ? '#ffffff'
              : outcome === 'UP'
                ? '#00ff00'
                : outcome === 'DOWN'
                  ? '#ff3b3b'
                  : '#ffffff';
            return (
              <g key={w.closeMs}>
                <rect
                  x={bx}
                  y={TOP}
                  width={bandWidth}
                  height={QUOTE_BOTTOM - TOP}
                  fill={w.current ? '#00ff00' : '#ffffff'}
                  fillOpacity={w.current ? 0.045 : i % 2 ? 0.02 : 0}
                />
                <line
                  x1={bx}
                  x2={bx}
                  y1={TOP - 64}
                  y2={QUOTE_BOTTOM}
                  stroke="#ffffff"
                  strokeOpacity="0.14"
                  vectorEffect="non-scaling-stroke"
                />
                {traded && (
                  <rect x={bx + 1} y={TOP - 2} width={bandWidth - 2} height={3} fill={MAGENTA} />
                )}
                {bandWidth >= 70 && winStrike != null && (
                  <text x={bx + 6} y={TOP - 50} fontSize={wide ? 11 : 10} fontWeight="600">
                    <tspan fill={TARGET_YELLOW}>{btcLabel(winStrike, wide)}</tspan>
                    {winPrice != null && (
                      <>
                        <tspan fill="#ffffff" fillOpacity="0.5">
                          {wide ? ' → ' : '→'}
                        </tspan>
                        <tspan fill={winPrice > winStrike ? '#00ff00' : '#ff3b3b'}>
                          {btcLabel(winPrice, wide)}
                          {w.current && wide ? ' now' : ''}
                        </tspan>
                      </>
                    )}
                  </text>
                )}
                {bandWidth >= 70 && (w.row != null || w.current) ? (
                  <text x={bx + 6} y={TOP - 32} fontSize={wide ? 11 : 10} fontWeight="600">
                    <tspan fill="#ffffff" fillOpacity="0.5">
                      {wide && betSides.length ? 'Bet ' : ''}
                    </tspan>
                    <tspan
                      fill={
                        realSides.length ? '#00ff00' : paperSides.length ? '#00ffff' : '#ffffff'
                      }
                      fillOpacity={betSides.length ? 1 : 0.5}
                    >
                      {betText}
                    </tspan>
                    <tspan fill="#ffffff" fillOpacity="0.5">
                      {wide ? ' · Was ' : ' → '}
                    </tspan>
                    <tspan
                      fill={
                        outcome === 'UP' ? '#00ff00' : outcome === 'DOWN' ? '#ff3b3b' : '#ffffff'
                      }
                      fillOpacity={outcome ? 1 : 0.5}
                    >
                      {outcome
                        ? `${outcome === 'UP' ? '▲' : '▼'}${wide ? ` ${outcome}` : ''}`
                        : '…'}
                    </tspan>
                  </text>
                ) : null}
                <text x={bx + 6} y={TOP - 10} fontSize="12" fill="#ffffff" fillOpacity="0.6">
                  {bandWidth >= 130 ? clock(w.openMs) : ''}
                </text>
                <text
                  x={bx + bandWidth - 6}
                  y={TOP - 10}
                  fontSize="12"
                  fontWeight="600"
                  textAnchor="end"
                  fill={tagColor}
                >
                  {label}
                  {traded && bandWidth > 150 && w.row?.pnlCents != null
                    ? ` ${signedDollars(w.row.pnlCents)}`
                    : ''}
                </text>
              </g>
            );
          })}
          <line
            x1={RIGHT}
            x2={RIGHT}
            y1={TOP - 20}
            y2={QUOTE_BOTTOM}
            stroke="#00ff00"
            strokeOpacity="0.5"
            vectorEffect="non-scaling-stroke"
          />

          {scale.ticks.map((t) => (
            <g key={t}>
              <line
                x1={LEFT}
                x2={RIGHT}
                y1={scale.y(t)}
                y2={scale.y(t)}
                stroke="#ffffff"
                strokeOpacity="0.06"
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={RIGHT + 8}
                y={scale.y(t) + 4}
                fontSize="11"
                fill="#ffffff"
                fillOpacity="0.45"
              >
                {Math.round(t).toLocaleString('en-US')}
              </text>
            </g>
          ))}

          {windows.map((w) => {
            const s = w.current ? target : (w.row?.strike ?? null);
            if (s == null) return null;
            const estimated = w.current && estText != null;
            return (
              <g key={w.closeMs}>
                <line
                  x1={scale.x(w.fromMs)}
                  x2={scale.x(w.toMs)}
                  y1={scale.y(s)}
                  y2={scale.y(s)}
                  stroke={TARGET_YELLOW}
                  strokeOpacity={w.current ? 1 : 0.55}
                  strokeWidth={w.current ? 1.5 : 1}
                  strokeDasharray={w.current && !estimated ? undefined : estimated ? '8 5' : '5 4'}
                  vectorEffect="non-scaling-stroke"
                />
                {estimated && (
                  <text
                    x={scale.x(w.fromMs) + 6}
                    y={scale.y(s) - 6}
                    fontSize="12"
                    fontWeight="600"
                    fill={TARGET_YELLOW}
                  >
                    Est. strike {estText}
                  </text>
                )}
              </g>
            );
          })}
        </>
      ),
    [scale, windows, strike, target, estText, nowPrice],
  );
  const overlay = useMemo(
    () =>
      scale && (
        <>
          <line
            x1={LEFT}
            x2={RIGHT}
            y1={scale.yq(50)}
            y2={scale.yq(50)}
            stroke="#ffffff"
            strokeOpacity="0.15"
            strokeDasharray="3 4"
            vectorEffect="non-scaling-stroke"
          />
          <line
            x1={LEFT}
            x2={RIGHT}
            y1={QUOTE_TOP - 14}
            y2={QUOTE_TOP - 14}
            stroke="#ffffff"
            strokeOpacity="0.14"
            vectorEffect="non-scaling-stroke"
          />
          <text x={RIGHT + 8} y={QUOTE_TOP + 4} fontSize="11" fill="#ffffff" fillOpacity="0.45">
            100¢
          </text>
          <text x={RIGHT + 8} y={scale.yq(50) + 4} fontSize="11" fill="#ffffff" fillOpacity="0.45">
            UP 50¢
          </text>
          <text x={RIGHT + 8} y={QUOTE_BOTTOM + 2} fontSize="11" fill="#ffffff" fillOpacity="0.45">
            0¢
          </text>
          <g clipPath={`url(#${id}-plot)`}>
            {quoteRows.map((rows, i) => {
              const pts = rows
                .filter((p) => p.yesAskCents != null)
                .map((p) => ({
                  x: scale.x(Math.min(p.t, windows[i].closeMs)),
                  y: scale.yq(p.yesAskCents as number),
                }));
              return pts.length > 1 ? (
                <path
                  key={windows[i].closeMs}
                  d={path(pts)}
                  fill="none"
                  stroke="#ffffff"
                  strokeOpacity="0.85"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null;
            })}
          </g>

          {windows.map((w) => (
            <text
              key={w.closeMs}
              x={scale.x(w.toMs)}
              y={H - 8}
              fontSize="11"
              textAnchor={w.toMs === x1 ? 'end' : 'middle'}
              fill="#ffffff"
              fillOpacity="0.45"
            >
              {clock(w.toMs)}
            </text>
          ))}

          {marks.map((t) => {
            const at = Date.parse(t.at);
            const mx = scale.x(at);
            const my = scale.y(t.spot ?? nearest(series, at)?.p ?? scale.lo);
            const upSide = t.side === 'yes';
            const tip = upSide ? my - 16 : my + 16;
            const base = upSide ? my - 4 : my + 4;
            const paid = t.priceCents == null ? null : upSide ? t.priceCents : 100 - t.priceCents;
            const color = { magenta: MAGENTA, orange: ORANGE, green: GREEN, cyan: CYAN }[
              markTone(t)
            ];
            return (
              <g key={t.id}>
                <line
                  x1={mx}
                  x2={mx}
                  y1={TOP}
                  y2={QUOTE_BOTTOM}
                  stroke={color}
                  strokeOpacity="0.45"
                  strokeDasharray="2 3"
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  d={`M${mx},${tip}L${mx - 8},${base}L${mx + 8},${base}Z`}
                  fill={color}
                  stroke="#000"
                  strokeWidth="1.5"
                  vectorEffect="non-scaling-stroke"
                />
                <circle cx={mx} cy={my} r="3.5" fill="#000" stroke={color} strokeWidth="2" />
                <text
                  x={mx}
                  y={upSide ? tip - 4 : tip + 12}
                  fontSize="10"
                  fontWeight="600"
                  textAnchor="middle"
                  fill={color}
                >
                  {clock(at)}
                </text>
                {paid != null && (
                  <circle
                    cx={mx}
                    cy={scale.yq(paid)}
                    r="4"
                    fill={color}
                    stroke="#000"
                    strokeWidth="1.5"
                  />
                )}
              </g>
            );
          })}
        </>
      ),
    [scale, windows, quoteRows, marks, series, x1, id],
  );

  const last = series[series.length - 1] ?? null;
  const lineColor = up === false ? '#ff3b3b' : '#00ff00';

  return (
    <div className="glass-panel glass-panel--lit rounded-2xl p-4 sm:p-5">
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr_auto_auto] lg:items-end [&>*]:min-w-0">
        <div>
          <p className="flex items-center gap-2 text-[11px] uppercase tracking-[0.2em] text-white/60">
            <span
              className={`inline-block h-2 w-2 rounded-full ${feed.connected ? `bg-vitae-green ${kalshiStyles.pulse}` : 'bg-vitae-red'}`}
              aria-hidden
            />
            {estimate
              ? 'BTC · Kalshi index, live estimate'
              : indexPrice != null
                ? 'BTC · Kalshi index (BRTI)'
                : `BTC-USD · Coinbase ${feed.connected ? 'live' : 'reconnecting'}`}
            {indexPrice != null && (
              <span className="normal-case tracking-normal text-white/50">
                {`· last official ${usd(indexPrice)} `}
                {indexAvg != null ? `· 60 s avg ${usd(indexAvg)}` : ''}
              </span>
            )}
          </p>
          {coinbaseSeries.length > 1 && (
            <p className="mt-1 text-[11px] text-white/50">
              <span style={{ color: lineColor }}>Thick line</span> Kalshi&apos;s index, green above
              the strike and red below, live tip estimated ·{' '}
              <span className="text-white/70">grey line</span> raw Coinbase trades
            </p>
          )}
          {probe && <p className="mt-1 font-mono text-[10px] text-white/50">{probe}</p>}
          <p
            key={shown ?? 'none'}
            className={`mt-1 text-4xl font-semibold tabular-nums sm:text-5xl ${shownDir === 'up' ? kalshiStyles.up : shownDir === 'down' ? kalshiStyles.down : ''}`}
          >
            {usd(shown)}
          </p>
          <p className="mt-1 text-sm">
            {gap == null || !target ? (
              <span className="text-white/60">Waiting for the window&apos;s strike</span>
            ) : (
              <>
                <span className={up ? 'text-vitae-green' : 'text-vitae-red'}>
                  {gap >= 0 ? '+' : '−'}
                  {usd(Math.abs(gap))} ({signedPct(gap / target, 3)})
                </span>{' '}
                <span className="text-white/60">
                  vs{' '}
                  {estStrike ? `est. strike ${estimateLabel(estStrike)}` : `strike ${usd(strike)}`}{' '}
                  ·
                </span>{' '}
                <span className={up ? 'text-vitae-green' : 'text-vitae-red'}>
                  {up ? 'UP' : 'DOWN'}
                </span>{' '}
                <span className="text-white/60">wins if it closes here</span>
              </>
            )}
          </p>
          <p className="mt-1 text-xs" style={{ color: GHOST }}>
            {pendingProj ? (
              <>
                Awaiting Kalshi&apos;s official strike · projected {usd(pendingProj.mid)}
                {` · +${Math.max(0, Math.round((now - windowClose + Q) / 1000))} s`}
              </>
            ) : lockLive && lock ? (
              <>
                Locked to official {usd(lock.official)} · projection {usd(lock.proj.mid)} missed by{' '}
                {usd(Math.abs(lock.proj.mid - lock.official))}
              </>
            ) : nextProj ? (
              <>
                Next strike (projected) {usd(nextProj.mid)} ± {usd(nextProj.hi - nextProj.mid)} ·
                official posts in {mmss(Math.round(nextProj.secsLeft))}
              </>
            ) : null}
            {forecasts && (
              <span className="text-white/50">
                {` · last ${forecasts.n}: avg miss ${usd(forecasts.meanAbs)}, ${forecasts.coverage == null ? '' : `${Math.round(forecasts.coverage * 100)}% inside band`}`}
              </span>
            )}
          </p>
        </div>

        <div>
          <div className="flex items-baseline justify-between text-[11px] uppercase tracking-[0.2em] text-white/60">
            <span>Kalshi {currentTicker ? shortTicker(currentTicker) : '15 min window'}</span>
            <span>{model == null ? '' : `model UP ${pct(model)}`}</span>
          </div>
          <div className="mt-2 flex h-9 overflow-hidden rounded-lg border border-white/10 text-sm font-semibold">
            <div
              className="flex items-center justify-start bg-vitae-green/15 px-3 text-vitae-green"
              style={{ width: `${Math.min(88, Math.max(12, upCents ?? 50))}%` }}
            >
              UP {cents(upCents)}
            </div>
            <div className="flex flex-1 items-center justify-end bg-vitae-red/15 px-3 text-vitae-red">
              DOWN {cents(downCents)}
            </div>
          </div>
          <div
            className="mt-2 h-1 overflow-hidden rounded-full bg-white/10"
            role="progressbar"
            aria-label="Time through the window"
            aria-valuemin={0}
            aria-valuemax={WINDOW_SECS}
            aria-valuenow={WINDOW_SECS - left}
          >
            <div
              className="h-full bg-vitae-green"
              style={{ width: `${((WINDOW_SECS - left) / WINDOW_SECS) * 100}%` }}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-x-5 gap-y-3 lg:flex-col lg:items-end lg:gap-2">
          <div className="lg:text-right">
            <p className="text-[11px] uppercase tracking-[0.2em] text-white/60">Closes in</p>
            <Countdown closeMs={windowClose} />
            <p className="mt-1 text-[11px] uppercase tracking-[0.2em] text-vitae-magenta/90">
              Live bet
            </p>
            {liveBet ? (
              <p className="text-sm font-semibold tabular-nums text-vitae-magenta">
                {dollars(liveBet.stake)} · expected{' '}
                {liveBet.expected == null ? '—' : signedDollars(liveBet.expected)}
              </p>
            ) : (
              <p className="text-sm font-semibold text-vitae-magenta/50">none this window</p>
            )}
          </div>
        </div>

        <div
          className={`rounded-lg border px-3 py-2 lg:w-56 ${call?.action === 'buy' ? (call.side === 'yes' ? 'border-vitae-green/60 bg-vitae-green/10' : 'border-vitae-red/60 bg-vitae-red/10') : 'border-white/10'}`}
          aria-live="polite"
        >
          <p className="text-[11px] uppercase tracking-[0.2em] text-white/60">
            Chart call, <span className="text-vitae-cyan">paper</span> test
          </p>
          {!call ? (
            <p className="mt-1 text-sm text-white/60">
              Waiting for the strike and an hour of prices
            </p>
          ) : (
            <>
              <p
                className={`text-2xl font-semibold tabular-nums ${call.side === 'yes' ? 'text-vitae-green' : 'text-vitae-red'}`}
              >
                {call.action === 'buy' ? 'BUY ' : ''}
                {call.side === 'yes' ? 'UP' : 'DOWN'} {call.fairCents}%
              </p>
              <p className="text-xs tabular-nums text-white/80">
                {call.maxBuyCents >= 50
                  ? `Pay ${cents(call.maxBuyCents)} or less · now ${cents(call.askCents)}`
                  : `Too close to call · now ${cents(call.askCents)}`}
              </p>
              <p className="text-[11px] text-white/60">
                {call.action === 'buy' ? 'Buy' : 'Wait'}: {call.reason}
              </p>
            </>
          )}
        </div>
      </div>

      <Buys
        ticker={currentTicker}
        upCents={upCents}
        downCents={downCents}
        upBidCents={upBid}
        downBidCents={downBid}
        bought={bought}
        left={left}
      />

      <div className="relative mt-4">
        {!view ? (
          <p className="py-24 text-center text-sm text-white/60">Waiting for the first price.</p>
        ) : (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className="block h-auto w-full touch-none select-none"
            role="img"
            aria-label={`Bitcoin price from Coinbase over the last ${minutes} minutes across Kalshi's 15-minute windows, with each window's strike, result and the bot's trades`}
            onPointerMove={(e) => pick(e.clientX)}
            onPointerDown={(e) => pick(e.clientX)}
            onPointerLeave={() => setHover(null)}
          >
            <defs>
              <linearGradient id={`${id}-wash`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={lineColor} stopOpacity="0.16" />
                <stop offset="100%" stopColor={lineColor} stopOpacity="0" />
              </linearGradient>
              <clipPath id={`${id}-plot`}>
                <rect x={LEFT} y={TOP} width={RIGHT - LEFT} height={QUOTE_BOTTOM - TOP} />
              </clipPath>
            </defs>

            {backdrop}

            {ghost &&
              (() => {
                const cur = windows.find((w) => w.current);
                const gx0 = pendingProj && cur ? view.x(cur.fromMs) : LEFT + (RIGHT - LEFT) * 0.82;
                const gx1 = pendingProj && cur ? view.x(cur.toMs) : RIGHT;
                const top = Math.max(TOP, view.y(ghost.hi));
                const bottom = Math.min(MAIN_BOTTOM, view.y(ghost.lo));
                return (
                  <g aria-label="Projected strike">
                    <rect
                      x={gx0}
                      y={top}
                      width={Math.max(0, gx1 - gx0)}
                      height={Math.max(2, bottom - top)}
                      fill={GHOST}
                      fillOpacity="0.14"
                    />
                    <line
                      x1={gx0}
                      x2={gx1}
                      y1={view.y(ghost.mid)}
                      y2={view.y(ghost.mid)}
                      stroke={GHOST}
                      strokeWidth="1.5"
                      strokeDasharray="2 4"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                    <text
                      x={gx1 - 4}
                      y={Math.max(TOP + 12, view.y(ghost.mid) - 6)}
                      fontSize="10"
                      fontWeight="600"
                      textAnchor="end"
                      fill={GHOST}
                    >
                      {pendingProj ? 'PROJECTED STRIKE · awaiting official' : 'NEXT STRIKE ≈'}{' '}
                      {btcLabel(ghost.mid, true)}
                    </text>
                  </g>
                );
              })()}
            {lockLive && lock && (
              <g
                style={{
                  transform: `translateY(${lockShown ? view.y(lock.official) - view.y(lock.proj.mid) : 0}px)`,
                  opacity: lockShown ? 0 : 0.9,
                  transition: 'transform 0.7s ease-out, opacity 1.2s ease-in 0.7s',
                }}
              >
                <line
                  x1={LEFT}
                  x2={RIGHT}
                  y1={view.y(lock.proj.mid)}
                  y2={view.y(lock.proj.mid)}
                  stroke={GHOST}
                  strokeWidth="1.5"
                  strokeDasharray="2 4"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            )}

            <g clipPath={`url(#${id}-plot)`}>
              <History id={id} line={view.line} area={view.area} color={lineColor} />
              {estimate && estimate.line.length > 1 && (
                <path
                  d={view.estimateLine}
                  fill="none"
                  stroke={lineColor}
                  strokeWidth="2"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {view.tip && <circle cx={view.tip.x} cy={view.tip.y} r="4" fill={lineColor} />}
              {coinbaseSeries.length > 1 && (
                <path
                  d={view.coinbaseLine}
                  fill="none"
                  stroke="rgba(255,255,255,0.28)"
                  strokeWidth="1"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>

            {overlay}

            {last && (
              <g>
                <circle
                  cx={view.x(last.t)}
                  cy={view.y(last.p)}
                  r="9"
                  fill={lineColor}
                  fillOpacity="0.2"
                />
                <circle
                  cx={view.x(last.t)}
                  cy={view.y(last.p)}
                  r="4"
                  fill={lineColor}
                  stroke="#000"
                  strokeWidth="1.5"
                />
                <line
                  x1={view.x(last.t)}
                  x2={RIGHT}
                  y1={view.y(last.p)}
                  y2={view.y(last.p)}
                  stroke={lineColor}
                  strokeOpacity="0.35"
                  strokeDasharray="2 3"
                  vectorEffect="non-scaling-stroke"
                />
                <rect
                  x={RIGHT + 2}
                  y={view.y(last.p) - 10}
                  width={80}
                  height={20}
                  rx={4}
                  fill={lineColor}
                />
                <text
                  x={RIGHT + 42}
                  y={view.y(last.p) + 4}
                  fontSize="12"
                  fontWeight="700"
                  textAnchor="middle"
                  fill="#000"
                >
                  {last.p.toLocaleString('en-US', { maximumFractionDigits: 0 })}
                </text>
              </g>
            )}

            {hover != null && hovered?.sample && (
              <g>
                <line
                  x1={view.x(hover)}
                  x2={view.x(hover)}
                  y1={TOP}
                  y2={QUOTE_BOTTOM}
                  stroke="#ffffff"
                  strokeOpacity="0.4"
                  vectorEffect="non-scaling-stroke"
                />
                <circle
                  cx={view.x(hovered.sample.t)}
                  cy={view.y(hovered.sample.p)}
                  r="5"
                  fill="#000"
                  stroke="#ffffff"
                  strokeWidth="2"
                />
              </g>
            )}
          </svg>
        )}

        {view && hover != null && hovered?.sample && (
          <div
            className={`pointer-events-none absolute top-10 w-52 rounded-lg border bg-black/90 px-3 py-2 text-xs backdrop-blur ${hovered.trade ? { magenta: 'border-vitae-magenta', orange: 'border-vitae-orange', green: 'border-vitae-green', cyan: 'border-vitae-cyan' }[markTone(hovered.trade)] : 'border-white/15'}`}
            style={{
              left: `min(max(${(view.x(hover) / W) * 100}% + 12px, 0%), calc(100% - 13.5rem))`,
            }}
          >
            <p className="text-white/60">{clockSeconds(hovered.sample.t)} HST</p>
            <p className="mt-0.5 text-sm font-semibold text-white">{usd(hovered.sample.p)}</p>
            {hovered.winStrike != null && (
              <p className="mt-0.5 text-white/60">
                {signedPct((hovered.sample.p - hovered.winStrike) / hovered.winStrike, 3)} vs strike{' '}
                {usd(hovered.winStrike)}
              </p>
            )}
            {hovered.quote?.yesAskCents != null && (
              <p className="mt-0.5 text-white/60">
                UP {cents(hovered.quote.yesAskCents)}
                {hovered.quote.yesBidCents != null && (
                  <> · DOWN {cents(100 - hovered.quote.yesBidCents)}</>
                )}
              </p>
            )}
            {hovered.win?.row?.outcome && (
              <p className="mt-0.5 text-white/60">
                Window closed{' '}
                <span
                  className={
                    hovered.win.row.outcome === 'UP' ? 'text-vitae-green' : 'text-vitae-red'
                  }
                >
                  {hovered.win.row.outcome}
                </span>
              </p>
            )}
            {hovered.trade && (
              <p
                className={`mt-1.5 border-t pt-1.5 ${{ magenta: 'border-vitae-magenta/40 text-vitae-magenta', orange: 'border-vitae-orange/40 text-vitae-orange', green: 'border-vitae-green/40 text-vitae-green', cyan: 'border-vitae-cyan/40 text-vitae-cyan' }[markTone(hovered.trade)]}`}
              >
                {hovered.trade.source === 'manual'
                  ? 'Manual: bought'
                  : hovered.trade.live
                    ? isVps(hovered.trade)
                      ? 'Your Account: bought'
                      : 'Real money: bought'
                    : 'Paper: bought'}{' '}
                {sideLabel(hovered.trade.side, hovered.trade.ticker)} at{' '}
                {cents(hovered.trade.priceCents)} ×{hovered.trade.count ?? '—'} ·{' '}
                {clockSeconds(Date.parse(hovered.trade.at))}
                <span className="block text-white">
                  {hovered.trade.pnlCents == null
                    ? 'pending'
                    : `${hovered.trade.pnlCents > 0 ? 'Won' : 'Lost'} ${signedDollars(hovered.trade.pnlCents)}`}
                </span>
              </p>
            )}
          </div>
        )}
      </div>

      <div
        className="mx-auto mt-3 flex w-fit max-w-full rounded-lg border border-white/15 text-xs"
        role="group"
        aria-label="Chart range"
      >
        {RANGES.map((r) => (
          <button
            key={r.label}
            type="button"
            aria-pressed={minutes === r.minutes}
            onClick={() => setMinutes(r.minutes)}
            className={`whitespace-nowrap px-2.5 py-1.5 tracking-[0.15em] first:rounded-l-lg sm:px-3 last:rounded-r-lg ${minutes === r.minutes ? 'bg-vitae-green text-black' : 'text-white/60 hover:text-white'}`}
          >
            {r.label}
          </button>
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-white/60">
        <li>
          <span className="mr-1.5 inline-block h-0.5 w-4 bg-vitae-green align-middle" aria-hidden />
          Bitcoin, Coinbase
        </li>
        <li>
          <span
            className="mr-1.5 inline-block h-0.5 w-4 bg-vitae-yellow align-middle"
            aria-hidden
          />
          Strike of each window: above it UP wins. Dashed in the open window until Kalshi posts it
        </li>
        <li>
          <span className="mr-1.5 text-vitae-green" aria-hidden>
            ▲▼
          </span>
          Bot real money buy, UP or DOWN, with the time
        </li>
        <li>
          <span className="mr-1.5 text-vitae-magenta" aria-hidden>
            ▲▼
          </span>
          <span className="text-vitae-magenta">Manual</span> buy, UP or DOWN, with the time
        </li>
        <li>
          <span className="mr-1.5 text-vitae-cyan" aria-hidden>
            ▲▼
          </span>
          <span className="text-vitae-cyan">Paper</span> buy, UP or DOWN, with the time
        </li>
        <li>
          <span className="mr-1.5 inline-block h-0.5 w-4 bg-white align-middle" aria-hidden />
          Kalshi price of UP, lower panel
        </li>
        <li>Each column is one 15-minute window, tagged with how it closed. Times are Honolulu.</li>
      </ul>
    </div>
  );
}
