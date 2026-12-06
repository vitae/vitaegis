// Appends what the bot saw since the last run: quotes from its journal, settled windows from its calibration log,
// one-minute candles from Coinbase. Safe to rerun; learn.js runs it every hour. Prints one line per source.
const fs = require('fs');
const { execFileSync } = require('child_process');
const dir = __dirname + '/';
const CALIB = process.env.KR_CALIB_DIR || '/var/lib/kalshirust';
const closeTime = (ticker) => { const m = ticker.match(/-(\d\d)([A-Z]{3})(\d\d)(\d\d)(\d\d)-/); if (!m) return null; const mon = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 }[m[2]]; return Date.UTC(2000 + +m[1], mon, +m[3], +m[4], +m[5]) / 1000; };
const lines = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function quotes() {
  const f = dir + 'quotes.csv'; const all = lines(f); const last = all[all.length - 1].split(',');
  const lastT = Date.parse(last[1]) / 1000; const lastTicker = last[0];
  const seen = new Set(all.filter((l) => l.startsWith(lastTicker + ',')).map((l) => { const v = l.split(','); return v[0] + '|' + v[2]; }));
  let out;
  try { out = execFileSync('journalctl', ['-u', 'kalshi-bot', '-o', 'short-unix', '--no-pager', '--since', '@' + Math.floor(lastT - 120)], { encoding: 'utf8', maxBuffer: 1 << 30 }); }
  catch (e) { return `quotes: journal unavailable (${String(e.message).split('\n')[0]})`; }
  const re = /^(\d+\.\d+) \S+ \S+ \[TICK\] (KXBTC15M-\S+) \| (\d+)s left \| spot ([\d.]+) vs strike ([\d.]+) .*\| yes (\d+)c\/(\d+)c/;
  const rows = [];
  for (const line of out.split('\n')) { const m = re.exec(line); if (!m) continue; const t = +m[1]; const key = m[2] + '|' + m[3]; if (t <= lastT || seen.has(key)) continue; seen.add(key);
    rows.push([m[2], new Date(t * 1000).toISOString(), m[3], m[6], m[7], 100 - +m[6], m[4], m[5]].join(',')); }
  if (rows.length) fs.appendFileSync(f, rows.join('\n') + '\n');
  return `quotes: +${rows.length} (through ${(rows.length ? rows[rows.length - 1].split(',')[1] : last[1]).slice(0, 19)}Z)`;
}

function closes() {
  const f = dir + 'closes.csv'; const have = new Set(lines(f).map((l) => l.split(',')[0]));
  const settled = new Map();
  let files; try { files = fs.readdirSync(CALIB).filter((x) => /^settle_calib.*\.jsonl$/.test(x)).sort(); } catch (e) { return `closes: ${CALIB} unreadable`; }
  for (const x of files) for (const line of lines(CALIB + '/' + x)) { try { const r = JSON.parse(line); if (r.ticker && r.settled > 0 && r.strike > 0) settled.set(r.ticker, r); } catch {} }
  const now = Date.now() / 1000; const rows = [];
  for (const [tk, r] of settled) { const ct = closeTime(tk); if (have.has(tk) || !ct || ct > now - 30) continue; rows.push([tk, new Date(ct * 1000).toISOString(), 0, '', '', '', r.settled, r.strike].join(',')); }
  rows.sort(); if (rows.length) fs.appendFileSync(f, rows.join('\n') + '\n');
  return `closes: +${rows.length}${rows.length ? ' (last ' + rows[rows.length - 1].split(',')[0] + ')' : ''}, ${have.size - 1 + rows.length} windows settled`;
}

async function candles() {
  const f = dir + 'candles.csv'; const all = lines(f); const lastC = +all[all.length - 1].split(',')[0];
  const end = Math.floor(Date.now() / 1000 / 60) * 60; const rows = new Map(); let failed = 0;
  for (let t = lastC + 60; t < end; t += 300 * 60) {
    const e = Math.min(t + 300 * 60, end);
    const url = `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=${new Date(t * 1000).toISOString()}&end=${new Date(e * 1000).toISOString()}`;
    let ok = false;
    for (let attempt = 0; attempt < 5 && !ok; attempt++) {
      try { const r = await fetch(url, { headers: { 'User-Agent': 'kalshirust-research' } }); if (r.status === 429) { await sleep(1500); continue; } if (!r.ok) throw new Error('HTTP ' + r.status); for (const c of await r.json()) if (c[0] > lastC) rows.set(c[0], c); ok = true; }
      catch { await sleep(1000 * (attempt + 1)); }
    }
    if (!ok) failed++;
    await sleep(150);
  }
  const sorted = [...rows.values()].sort((a, b) => a[0] - b[0]);
  if (sorted.length) fs.appendFileSync(f, sorted.map((c) => [c[0], c[3], c[2], c[1], c[4], c[5]].join(',')).join('\n') + '\n');
  return `candles: +${sorted.length}${failed ? ` (${failed} chunks failed)` : ''} (through ${new Date((sorted.length ? sorted[sorted.length - 1][0] : lastC) * 1000).toISOString().slice(0, 16)}Z)`;
}

(async () => { console.log(quotes()); console.log(closes()); console.log(await candles()); })();
