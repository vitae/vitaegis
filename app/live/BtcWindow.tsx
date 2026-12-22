'use client';

import { useEffect, useMemo, useState } from 'react';
import { useCoinbaseTicker } from '../kalshi/useFeeds';
import styles from './live.module.css';

const WINDOW_MS = 15 * 60_000;
const W = 1600;
const H = 240;
const PAD = 6;
const GREEN = '#00ff00';
const RED = '#ff0000';

interface MarketBits {
  strike: number | null;
  closeMs: number | null;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const usd = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });

export default function BtcWindow() {
  const feed = useCoinbaseTicker('BTC-USD', 1500);
  const [market, setMarket] = useState<MarketBits>({ strike: null, closeMs: null });
  const [candles, setCandles] = useState<{ t: number; p: number }[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let dead = false;
    const load = async () => {
      try {
        const r = await fetch('/api/live/btc-window', { cache: 'no-store' });
        const b = (await r.json()) as { strike: number | null; closeTime: string | null };
        const close = Date.parse(b.closeTime ?? '');
        if (!dead && b.strike != null && Number.isFinite(close))
          setMarket({ strike: b.strike, closeMs: close });
      } catch {
        /* keep the last window */
      }
    };
    void load();
    const t = setInterval(load, 10_000);
    return () => {
      dead = true;
      clearInterval(t);
    };
  }, []);

  const closeMs = market.closeMs && market.closeMs > now - 5000 ? market.closeMs : null;
  const startMs = closeMs ? closeMs - WINDOW_MS : null;

  useEffect(() => {
    if (!startMs) return;
    let dead = false;
    const url = `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=${new Date(startMs).toISOString()}&end=${new Date(startMs + WINDOW_MS).toISOString()}`;
    fetch(url)
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: number[][]) => {
        if (dead || !Array.isArray(rows)) return;
        setCandles(
          rows.map((c) => ({ t: c[0] * 1000 + 30_000, p: c[4] })).sort((a, b) => a.t - b.t),
        );
      })
      .catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [startMs]);

  const pts = useMemo(() => {
    if (!startMs) return [];
    const live = feed.history.filter((h) => h.t >= startMs);
    const firstLive = live[0]?.t ?? Infinity;
    return [...candles.filter((c) => c.t >= startMs && c.t < firstLive), ...live];
  }, [feed.history, candles, startMs]);

  const strike = market.strike;
  const price = feed.price;
  const left = closeMs ? Math.max(0, Math.round((closeMs - now) / 1000)) : null;
  const above = price != null && strike != null ? price >= strike : null;
  const color = '#ff8000';

  let path = '';
  let strikeY: number | null = null;
  if (startMs) {
    const vals = pts.map((x) => x.p).concat(strike != null ? [strike] : []);
    if (vals.length) {
      let lo = Math.min(...vals);
      let hi = Math.max(...vals);
      if (hi - lo < 20) {
        const mid = (hi + lo) / 2;
        lo = mid - 10;
        hi = mid + 10;
      }
      const y = (p: number) => PAD + (1 - (p - lo) / (hi - lo)) * (H - PAD * 2);
      const x = (t: number) => PAD + ((t - startMs) / WINDOW_MS) * (W - PAD * 2);
      if (pts.length > 1)
        path = pts
          .map((q, i) => `${i ? 'L' : 'M'}${x(q.t).toFixed(1)},${y(q.p).toFixed(1)}`)
          .join('');
      if (strike != null) strikeY = y(strike);
    }
  }

  return (
    <div className={`glass-panel ${styles.panel} ${styles.btcPanel}`}>
      <div className={styles.panelHead} style={{ color: color }}>
        bitcoin 15 min
        <span className={styles.spacer} />
        <span style={{ color: left != null && left <= 90 ? '#ffff00' : undefined }}>
          {left != null ? mmss(left) : '--:--'}
        </span>
      </div>
      <div className={styles.panelBody}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 13,
            marginBottom: 6,
          }}
        >
          <b style={{ color: above == null ? color : above ? GREEN : RED }}>
            {price != null ? usd(price) : 'connecting'}
          </b>
          {strike != null && price != null && (
            <span style={{ color: price >= strike ? GREEN : RED }}>
              {price >= strike ? '▲ +' : '▼ -'}
              {usd(Math.abs(price - strike))} vs target
            </span>
          )}
        </div>
        <div style={{ position: 'relative' }}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            width="100%"
            preserveAspectRatio="none"
            role="img"
            aria-label="Bitcoin price this window against the target"
          >
            {strikeY != null && (
              <line
                x1={PAD}
                x2={W - PAD}
                y1={strikeY}
                y2={strikeY}
                stroke="#ffff00"
                strokeWidth="1.5"
                strokeDasharray="8 5"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {path && strikeY != null && (
              <>
                <defs>
                  <clipPath id="btc-above">
                    <rect x="0" y="0" width={W} height={strikeY} />
                  </clipPath>
                  <clipPath id="btc-below">
                    <rect x="0" y={strikeY} width={W} height={H - strikeY} />
                  </clipPath>
                </defs>
                <path
                  d={path}
                  fill="none"
                  stroke={GREEN}
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                  clipPath="url(#btc-above)"
                />
                <path
                  d={path}
                  fill="none"
                  stroke={RED}
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                  clipPath="url(#btc-below)"
                />
              </>
            )}
            {path && strikeY == null && (
              <path
                d={path}
                fill="none"
                stroke={color}
                strokeWidth="1.8"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
          {strikeY != null && strike != null && (
            <span
              style={{
                position: 'absolute',
                right: 4,
                top: `${(strikeY / H) * 100}%`,
                transform: 'translateY(-110%)',
                color: '#ffff00',
                fontSize: 11,
                letterSpacing: '0.08em',
                textShadow: '0 0 6px #000',
              }}
            >
              STRIKE TARGET {usd(strike)}
            </span>
          )}
        </div>
        <div className={styles.note}>
          {strike != null ? `target ${usd(strike)}` : 'waiting for the next window'}
        </div>
      </div>
    </div>
  );
}
