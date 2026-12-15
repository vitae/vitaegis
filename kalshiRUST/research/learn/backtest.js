// Scores 15-minute BTC ideas over the bot's own quotes: $5 a trade at the ask, the Kalshi fee, settled by the bot's close.
//   node backtest.js                  score rules.json: train (windows before Nov 24) | test (Nov 24 on) | last 7 days
//   node backtest.js --rules f.json   score another rules file, same format: [{"name": "...", "expr": "<JS over q, Phi>"}]
//   node backtest.js build            recompute features.json from the CSVs (learn.js does this every hour)
// As a module: const bt = require('./backtest'); const quotes = bt.load(); bt.table(bt.scoreAll(rules, quotes))
// Each quote q carries: ticker, t (epoch), rem (seconds left), spot, strike, ya/na/yb (yes ask, no ask, yes bid, cents),
// yesWon (Kalshi's result, see results.csv), train, recent, d (% from strike), z (d over the 15 min vol for the time left), r1 r3 r5 r15 r30 r60 (% returns),
// vol15 vol60 (% per minute), rangepos (0..1 in the 60 min range), streak (signed run of minute closes), vwapdev, ema (10 vs 30),
// nearHi15, nearLo15, openMove (% since the window opened), hour (UTC).
const fs = require('fs');
const dir = __dirname + '/';
const csv = (f) => { const [h, ...rows] = fs.readFileSync(dir + f, 'utf8').trim().split('\n'); const k = h.split(','); return rows.map((r) => { const v = r.split(','); const o = {}; k.forEach((kk, i) => (o[kk] = v[i])); return o; }); };
// One line at a time without holding the file: quotes.csv and features.json outgrew the box's memory cap read whole.
function eachLine(f, fn) {
  const fd = fs.openSync(f, 'r'); const buf = Buffer.allocUnsafe(1 << 20); let rest = ''; let n;
  try {
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      const parts = (rest + buf.toString('utf8', 0, n)).split('\n'); rest = parts.pop();
      for (const l of parts) fn(l);
    }
    if (rest) fn(rest);
  } finally { fs.closeSync(fd); }
}
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const std = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
function Phi(z) { const t = 1 / (1 + 0.2316419 * Math.abs(z)); const d = 0.3989423 * Math.exp(-z * z / 2); let p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; }
const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
const nyOffset = (ms) => { const p = {}; for (const x of nyFmt.formatToParts(new Date(ms))) p[x.type] = +x.value; return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - ms; };
const closeCache = new Map();
const closeTime = (ticker) => { // KXBTC15M-26DEC060245-45 -> epoch of the close (the ticker is New York time)
  if (closeCache.has(ticker)) return closeCache.get(ticker);
  const m = ticker.match(/-(\d\d)([A-Z]{3})(\d\d)(\d\d)(\d\d)-/); if (!m) return null;
  const mon = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 }[m[2]];
  const wall = Date.UTC(2000 + +m[1], mon, +m[3], +m[4], +m[5]);
  const t = (wall - nyOffset(wall - nyOffset(wall))) / 1000;
  closeCache.set(ticker, t); return t;
};
const SPLIT = Date.UTC(2026, 10, 24) / 1000;
const RECENT_DAYS = 7;

function build() {
  const cand = csv('candles.csv').map((c) => ({ ts: +c.ts, o: +c.open, h: +c.high, l: +c.low, c: +c.close, v: +c.vol }));
  const byTs = new Map(cand.map((c) => [c.ts, c]));
  function lastCandle(ts) { for (let k = 0; k < 5; k++) { const c = byTs.get(ts - 60 * k); if (c) return c; } return null; }
  function series(ts, n) { const out = []; let miss = 0; for (let i = n - 1; i >= 0; i--) { const c = byTs.get(ts - 60 * i); if (c) out.push(c); else if (++miss > n * 0.2) return null; } return out.length >= Math.floor(n * 0.8) ? out : null; }
  const won = new Map();
  // Kalshi's own result where refresh.js has fetched it (results.csv); the bot's settle price against its strike otherwise.
  const official = new Map(); if (fs.existsSync(dir + 'results.csv')) for (const r of csv('results.csv')) if (r.result === 'yes' || r.result === 'no') official.set(r.ticker, r.result === 'yes');
  const lab = { official: 0, fallback: 0, disagree: [] };
  for (const r of csv('closes.csv')) if (+r.spot > 0 && +r.strike > 0) {
    const mine = +r.spot >= +r.strike;
    if (official.has(r.ticker)) { lab.official++; if (official.get(r.ticker) !== mine) lab.disagree.push(r.ticker); won.set(r.ticker, official.get(r.ticker)); } else { lab.fallback++; won.set(r.ticker, mine); }
  }
  fs.writeFileSync(dir + 'labels.json', JSON.stringify(lab));
  const quotes = []; let cols = null; const names = new Map();
  const out = fs.openSync(dir + 'features.json.tmp', 'w'); let pending = [];
  const flush = () => { if (pending.length) { fs.writeSync(out, pending.join('')); pending = []; } };
  eachLine(dir + 'quotes.csv', (line) => {
    if (!cols) { cols = line.split(','); return; }
    if (!line) return;
    const v = line.split(','); const q = {}; for (let i = 0; i < cols.length; i++) q[cols[i]] = v[i];
    if (!won.has(q.ticker)) return;
    if (!names.has(q.ticker)) names.set(q.ticker, q.ticker);
    q.ticker = names.get(q.ticker);
    const t = Date.parse(q.created_at) / 1000; const spot = +q.spot, strike = +q.strike;
    if (!(spot > 0 && strike > 0)) return;
    const minute = Math.floor(t / 60) * 60 - 60;
    const s60 = series(minute, 61); if (!s60) return;
    const closes = s60.map((c) => c.c);
    const ret = (k) => (spot / closes[closes.length - 1 - k] - 1) * 100;
    const lr = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
    const vol15 = std(lr.slice(-15)), vol60 = std(lr);
    const rem = +q.seconds_to_close; const remMin = Math.max(rem / 60, 0.25);
    const d = (spot - strike) / strike;
    const z = vol15 > 0 ? d / (vol15 * Math.sqrt(remMin)) : (d > 0 ? 9 : -9);
    const hi60 = Math.max(...s60.map((c) => c.h)), lo60 = Math.min(...s60.map((c) => c.l));
    const rangepos = hi60 > lo60 ? (spot - lo60) / (hi60 - lo60) : 0.5;
    const hi15 = Math.max(...s60.slice(-15).map((c) => c.h)), lo15 = Math.min(...s60.slice(-15).map((c) => c.l));
    let streak = 0; for (let i = closes.length - 1; i > 0; i--) { const up = closes[i] > closes[i - 1]; if (streak === 0) streak = up ? 1 : -1; else if ((streak > 0) === up) streak += up ? 1 : -1; else break; }
    const vw = s60.slice(-30); const vwap = vw.reduce((s, c) => s + c.c * c.v, 0) / Math.max(vw.reduce((s, c) => s + c.v, 0), 1e-9);
    const ema = (n) => { const k = 2 / (n + 1); let e = closes[0]; for (const c of closes) e = c * k + e * (1 - k); return e; };
    const open = lastCandle(closeTime(q.ticker) - 900);
    const row = { ticker: q.ticker, t, rem, spot, strike, ya: +q.yes_ask_cents, na: +q.no_ask_cents, yb: +q.yes_bid_cents, yesWon: won.get(q.ticker), train: closeTime(q.ticker) < SPLIT,
      d: d * 100, z, r1: ret(1), r3: ret(3), r5: ret(5), r15: ret(15), r30: ret(30), r60: ret(60), vol15: vol15 * 100, vol60: vol60 * 100, rangepos, streak, vwapdev: (spot / vwap - 1) * 100, ema: (ema(10) / ema(30) - 1) * 100,
      nearHi15: (hi15 - spot) / spot * 100, nearLo15: (spot - lo15) / spot * 100, openMove: open ? (spot / open.o - 1) * 100 : null, hour: new Date(t * 1000).getUTCHours() };
    pending.push((quotes.length ? ',\n' : '[\n') + JSON.stringify(row)); quotes.push(row);
    if (pending.length >= 2000) flush();
  });
  // features.json stays one JSON array, written one quote a line so load() can read it back a line at a time.
  pending.push(quotes.length ? '\n]\n' : '[]\n'); flush(); fs.closeSync(out);
  fs.renameSync(dir + 'features.json.tmp', dir + 'features.json');
  return quotes;
}

function readFeatures(fj) {
  const quotes = []; const names = new Map();
  eachLine(fj, (line) => {
    if (line.length < 3) return;
    if (line.startsWith('[{')) { for (const q of JSON.parse(line)) quotes.push(q); return; } // the old one-line file
    const q = JSON.parse(line.endsWith(',') ? line.slice(0, -1) : line);
    if (!names.has(q.ticker)) names.set(q.ticker, q.ticker);
    q.ticker = names.get(q.ticker); quotes.push(q);
  });
  return quotes;
}

let cache = null;
function load({ rebuild = false } = {}) {
  if (cache) return cache;
  const fj = dir + 'features.json';
  const newest = Math.max(...['quotes.csv', 'closes.csv', 'candles.csv', 'results.csv'].filter((f) => fs.existsSync(dir + f)).map((f) => fs.statSync(dir + f).mtimeMs));
  const fresh = fs.existsSync(fj) && fs.statSync(fj).mtimeMs >= newest;
  cache = !rebuild && fresh ? readFeatures(fj) : build();
  const cut = Date.now() / 1000 - RECENT_DAYS * 86400;
  for (const q of cache) q.recent = closeTime(q.ticker) >= cut;
  return cache;
}
function coverage(quotes) {
  const w = new Set(quotes.map((q) => q.ticker)); let first = Infinity, last = -Infinity; for (const q of quotes) { if (q.t < first) first = q.t; if (q.t > last) last = q.t; }
  const wins = (f) => new Set(quotes.filter(f).map((q) => q.ticker)).size;
  return { quotes: quotes.length, windows: w.size, first: new Date(first * 1000).toISOString().slice(0, 16) + 'Z', last: new Date(last * 1000).toISOString().slice(0, 16) + 'Z', train: wins((q) => q.train), test: wins((q) => !q.train), recent: wins((q) => q.recent) };
}

// $5 at the ask (whole contracts), the Kalshi fee rounded up to the cent, settled by the bot's own close.
function pnl(q, side) { const price = (side === 'yes' ? q.ya : q.na) / 100; if (!(price > 0 && price < 1)) return null; const n = Math.max(Math.floor(5 / price), 1); const fee = Math.ceil(7 * price * (1 - price) * n) / 100; const win = side === 'yes' ? q.yesWon : !q.yesWon; return (win ? n * (1 - price) : -n * price) - fee; }
const inSplit = { train: (q) => q.train, test: (q) => !q.train, recent: (q) => q.recent };
function score(rule, quotes) {
  const out = {};
  for (const split of ['train', 'test', 'recent']) {
    const seen = new Set(); const first = { n: 0, w: 0, p: 0 }, all = { n: 0, w: 0, p: 0 };
    for (const q of quotes) { if (!inSplit[split](q)) continue; const side = rule(q); if (!side) continue; const x = pnl(q, side); if (x == null) continue;
      all.n++; all.p += x; if (x > 0) all.w++; if (!seen.has(q.ticker)) { seen.add(q.ticker); first.n++; first.p += x; if (x > 0) first.w++; } }
    out[split] = { first, all };
  }
  return out;
}
const per = (s) => s.p / Math.max(s.n, 1);
function scoreAll(rules, quotes) {
  const results = [];
  for (const r of rules) { let f; try { f = new Function('q', 'Phi', 'return (' + r.expr + ')'); } catch (e) { results.push({ name: r.name, error: e.message }); continue; }
    try { results.push({ name: r.name, s: score((q) => f(q, Phi), quotes) }); } catch (e) { results.push({ name: r.name, error: e.message }); } }
  results.sort((a, b) => (b.s ? per(b.s.train.first) + per(b.s.test.first) : -1e9) - (a.s ? per(a.s.train.first) + per(a.s.test.first) : -1e9));
  return results;
}
const fmt = (s) => `${s.n}t ${s.n ? Math.round(100 * s.w / s.n) : 0}% ${s.p >= 0 ? '+' : ''}$${s.p.toFixed(0)}`;
function table(results) {
  const lines = [['rule'.padEnd(46), 'TRAIN first/window'.padEnd(22), 'TEST first/window'.padEnd(22), 'LAST 7d first'.padEnd(22), 'TEST all entries'.padEnd(22), 'LAST 7d all'].join(' ')];
  for (const r of results) lines.push(r.error ? `${r.name.padEnd(46)} ERROR ${r.error}` : [r.name.padEnd(46), fmt(r.s.train.first).padEnd(22), fmt(r.s.test.first).padEnd(22), fmt(r.s.recent.first).padEnd(22), fmt(r.s.test.all).padEnd(22), fmt(r.s.recent.all)].join(' '));
  return lines.join('\n');
}
module.exports = { load, build, coverage, score, scoreAll, table, pnl, Phi, closeTime, fmt, SPLIT, RECENT_DAYS, dir };

if (require.main === module) {
  const args = process.argv.slice(2);
  const quotes = load({ rebuild: args.includes('build') });
  const c = coverage(quotes);
  console.log(`quotes ${c.quotes} | windows ${c.windows} (train ${c.train}, test ${c.test}, last ${RECENT_DAYS} days ${c.recent}) | ${c.first} to ${c.last}`);
  if (fs.existsSync(dir + 'labels.json')) { const l = JSON.parse(fs.readFileSync(dir + 'labels.json', 'utf8')); console.log(`results: ${l.official} windows on Kalshi's own result, ${l.fallback} on the bot's settle price; the two disagree on ${l.disagree.length}`); }
  if (!args.includes('build')) {
    const rulesFile = args.includes('--rules') ? args[args.indexOf('--rules') + 1] : dir + 'rules.json';
    console.log(table(scoreAll(JSON.parse(fs.readFileSync(rulesFile, 'utf8')), quotes)));
  }
}
