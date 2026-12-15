// The hourly learn loop. Refreshes the data, rebuilds the chart features, re-scores every rule in rules.json, measures
// the live and paper book against what the chart expected, scans the comeback constants, and writes REPORT.md.
// Nothing here trades or touches the bot: it reads its logs and writes files in this folder.
const fs = require('fs');
const { spawnSync } = require('child_process');
const dir = __dirname + '/';
const DATA = process.env.KR_CALIB_DIR || '/var/lib/kalshirust';
const tradeFiles = () => [DATA, DATA + '/archive'].flatMap((d) => { try { return fs.readdirSync(d).filter((x) => /^(\d{8}T\d{6}Z-)?trades.*\.jsonl$/.test(x)).map((x) => d + '/' + x); } catch { return []; } });
const t0 = Date.now();
const log = dir + 'learn.log';
if (fs.existsSync(log) && fs.statSync(log).size > 1 << 20) fs.writeFileSync(log, fs.readFileSync(log, 'utf8').split('\n').slice(-300).join('\n'));

const r = spawnSync(process.execPath, [dir + 'refresh.js'], { encoding: 'utf8' });
const refreshNote = ((r.stdout || '') + (r.stderr || '')).trim() || 'refresh produced no output';

const bt = require('./backtest.js');
const quotes = bt.load({ rebuild: true });
const cov = bt.coverage(quotes);
const rules = JSON.parse(fs.readFileSync(dir + 'rules.json', 'utf8'));
const results = bt.scoreAll(rules, quotes);

// ---- the book: every settled trade the bot wrote, real and paper, by rule, against the chart's own expectation
const fmtS = (g) => `${g.n}t ${g.n ? Math.round(100 * g.w / g.n) : 0}% ${g.p >= 0 ? '+' : ''}$${g.p.toFixed(2)}`;
const expect = (g) => (g.pn ? `${Math.round(100 * g.e / g.pn)}% expected, z ${g.v > 0 ? ((g.w - g.e) / Math.sqrt(g.v)).toFixed(1) : '-'}` : 'no estimate');
let book = 'no trades log under ' + DATA, drift = '', logFrom = '', cbAll = null;
try {
  const trades = tradeFiles().flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((t) => t && t.pnl != null);
  logFrom = new Date(trades.reduce((m, t) => Math.min(m, t.close_ts), Infinity) * 1000).toISOString().slice(0, 10);
  const ruleOf = (t) => (t.source === 'shadow' ? 'paper ' : 'live ') + (((t.title || '').match(/\((?:paper: )?(.+)\)/) || [])[1] || t.title || String(t.client_order_id).split('-')[0]);
  const pSide = (t) => (t.model_prob == null ? null : t.side === 'yes' ? t.model_prob : 1 - t.model_prob); // model_prob is always P(yes)
  const now = Date.now() / 1000; const periods = { 'last 24h': now - 86400, 'last 7 days': now - 7 * 86400, 'all': 0 };
  const groups = {};
  for (const t of trades) for (const [p, since] of Object.entries(periods)) { if ((t.close_ts || 0) < since) continue; const k = ruleOf(t); groups[k] = groups[k] || {}; const g = (groups[k][p] = groups[k][p] || { n: 0, w: 0, p: 0, e: 0, v: 0, pn: 0 });
    g.n++; g.p += t.pnl; if (t.pnl > 0) g.w++; const ps = pSide(t); if (ps != null && ps > 0 && ps < 1) { g.e += ps; g.v += ps * (1 - ps); g.pn++; } }
  const names = Object.keys(groups).sort((a, b) => (groups[b]['last 7 days']?.n || 0) - (groups[a]['last 7 days']?.n || 0));
  book = ['| rule | last 24h | last 7 days | all (log from ' + logFrom + ') | expected vs won, 7 days |', '|---|---|---|---|---|'];
  for (const k of names) { const g = groups[k]; book.push(`| ${k} | ${g['last 24h'] ? fmtS(g['last 24h']) : '-'} | ${g['last 7 days'] ? fmtS(g['last 7 days']) : '-'} | ${fmtS(g['all'])} | ${g['last 7 days'] ? expect(g['last 7 days']) : '-'} |`); }
  book = book.join('\n');
  const cb = groups['paper comeback'] || groups['live comeback'];
  if (cb) cbAll = cb['all'];
} catch (e) { book += ' (' + e.message + ')'; }

// ---- the comeback scan: the live constants against their neighbours, repeat 15 s, cap 8 a side, not 22-23 UTC
const z15 = (q) => { const remMin = Math.max(q.rem / 60, 0.25); return q.vol15 > 0 ? q.d / (q.vol15 * Math.sqrt(remMin)) : (q.d > 0 ? 9 : -9); };
const byT = new Map(); for (const q of quotes) { if (!byT.has(q.ticker)) byT.set(q.ticker, []); byT.get(q.ticker).push(q); } for (const a of byT.values()) a.sort((x, y) => x.t - y.t);
// The Dec 7 skip and stake rules the bot applies: skip BTC in the top fifth of its 60-minute range against the trade; double the
// stake on a strong turn (3+ minute closes toward the side, bottom fifth of the range the trade's way, or vol15 under 0.8 of vol60).
const rangeWith = (q, s) => (s === 'yes' ? q.rangepos : 1 - q.rangepos);
const strongTurn = (q, s) => (s === 'yes' ? q.streak : -q.streak) >= 3 || rangeWith(q, s) < 0.2 || (q.vol60 > 0 && q.vol15 / q.vol60 < 0.8);
function comeback({ m = 10, askMin = 10, askMax = 29, turn = 0, lo = 120, hi = 600, rules = true }) {
  const g = { train: { n: 0, w: 0, p: 0 }, test: { n: 0, w: 0, p: 0 }, recent: { n: 0, w: 0, p: 0 } }; const byDay = {};
  for (const [, arr] of byT) { let last = -1e9; const cnt = { yes: 0, no: 0 };
    for (const q of arr) { if (q.rem < lo || q.rem > hi || q.t - last < 15 || q.hour >= 22) continue; const p = bt.Phi(z15(q)) * 100; let s = null;
      if (p - q.ya >= m && q.ya >= askMin && q.ya <= askMax && q.r1 > turn) s = 'yes'; else if (100 - p - q.na >= m && q.na >= askMin && q.na <= askMax && q.r1 < -turn) s = 'no';
      if (!s || cnt[s] >= 8 || (rules && rangeWith(q, s) >= 0.8)) continue; cnt[s]++; last = q.t; let x = bt.pnl(q, s); if (x == null) continue; if (rules && strongTurn(q, s)) x *= 2;
      const k = q.train ? 'train' : 'test'; g[k].n++; g[k].p += x; if (x > 0) g[k].w++; if (q.recent) { g.recent.n++; g.recent.p += x; if (x > 0) g.recent.w++; }
      const d = new Date(q.t * 1000).toISOString().slice(0, 10); byDay[d] = (byDay[d] || 0) + x; } }
  const days = Object.values(byDay); const tot = g.train.n + g.test.n; const totP = g.train.p + g.test.p;
  return { g, daysPos: days.filter((d) => d > 0).length, days: days.length, perEntry: tot ? totP / tot : 0 };
}
const grid = [{ m: 10, askMax: 49, turn: 0, rules: false }]; for (const m of [8, 10, 12, 15]) for (const askMax of [29, 39, 49]) for (const turn of [0, 0.03]) grid.push({ m, askMax, turn });
const rank = (x) => (x.g.test.n >= 100 && x.g.train.n >= 100 ? x.perEntry : x.perEntry - 1000); // rows with under 100 entries a half sink
const scan = grid.map((p) => ({ p, ...comeback(p) })).sort((a, b) => rank(b) - rank(a));
const live = (p) => p.m === 10 && p.askMax === 29 && p.turn === 0 && p.rules !== false;
const paper8 = (p) => p.m === 8 && p.askMax === 29 && p.turn === 0; // the second comeback, on paper since Dec 7 as "comeback8"
const liveRow = scan.find((x) => live(x.p));
if (cbAll) { const a = cbAll; const z = a.v > 0 ? (a.w - a.e) / Math.sqrt(a.v) : 0; const bt_ = liveRow ? `the backtest says ${Math.round(100 * (liveRow.g.train.w + liveRow.g.test.w) / Math.max(liveRow.g.train.n + liveRow.g.test.n, 1))}% wins and ${liveRow.perEntry >= 0 ? '+' : ''}$${liveRow.perEntry.toFixed(2)} an entry` : '';
  drift = `**Comeback since it went on paper (Dec 6):** ${fmtS(a)}, its own estimate expected ${Math.round(100 * a.e / Math.max(a.pn, 1))}% wins, z ${z.toFixed(1)}. ` + (a.n < 100 ? `Too few trades to judge: it needs 100+ (${bt_}).` : z < -2 ? `**Winning less than the chart says it should: the vol estimate or the turn filter is off. Investigate this before anything else.**` : z > 2 ? `Winning more than the chart says: the ask band could widen.` : `In line with the chart (${bt_}).`); }
const scanTable = ['| edge >= | ask | turn | train | test | last 7 days | days + | $ per entry |', '|---|---|---|---|---|---|---|---|',
  ...scan.map(({ p, g, daysPos, days, perEntry }) => `| ${p.m}c | 10-${p.askMax}c | r1 > ${p.turn}% | ${bt.fmt(g.train)} | ${bt.fmt(g.test)} | ${bt.fmt(g.recent)} | ${daysPos}/${days} | ${perEntry >= 0 ? '+' : ''}$${perEntry.toFixed(2)}${live(p) ? ' **(live)**' : paper8(p) ? ' **(paper comeback8)**' : p.rules === false ? ' (Dec 6 live rule, before the skip and stake rules)' : ''} |`)].join('\n');

// ---- Hermes's paper rule: the tune in force and its paper record beside the live rule's
let hermesStatus = ''; try { hermesStatus = require('./tune.js').status(); } catch (e) { hermesStatus = 'tune status unavailable: ' + e.message; }

// ---- the report
const now = new Date().toISOString().slice(0, 16) + 'Z';
const ruleTable = ['| rule | train, first entry a window | test | last 7 days | test, every entry | last 7 days, every entry |', '|---|---|---|---|---|---|',
  ...results.map((x) => x.error ? `| ${x.name} | ERROR ${x.error} | | | | |` : `| ${x.name} | ${bt.fmt(x.s.train.first)} | ${bt.fmt(x.s.test.first)} | ${bt.fmt(x.s.recent.first)} | ${bt.fmt(x.s.test.all)} | ${bt.fmt(x.s.recent.all)} |`)].join('\n');
const report = `# KALSHIRUST learn loop, ${now}

Rebuilt every 15 minutes from the bot's own logs. Nothing here trades. HERMES.md says how to use it.

**Data:** ${cov.quotes} quotes over ${cov.windows} settled windows, ${cov.first} to ${cov.last}. Train ${cov.train} windows (before Nov 24), test ${cov.test}, last ${bt.RECENT_DAYS} days ${cov.recent}.
Refresh: ${refreshNote.replace(/\n/g, '; ')}.

## The book: what the bot's rules did, real money and paper

${book}

${drift}

Columns are trades, win rate and profit. "Expected" averages each trade's own win estimate: the chart's probability where the rule has
one (comeback, chart, settle), otherwise the price paid, which is what the market expected. z is how many standard deviations the won
count sits from it. A rule that wins less than its estimate over 100+ trades is mispriced, not unlucky; one that wins more than the
price paid but loses money is being paid too little for its wins (the lead idea).

## Hermes's paper rule

The bot runs one paper rule ("hermes") on constants Hermes sends through "tune": a proposal is replayed here and reaches the bot
only if it passes the gates (100+ entries in each half, $0.50 or more per $5 staked at +1c in each half, the last 7 days positive).

${hermesStatus}

## The comeback constants against their neighbours

Trailing side, 2 to 10 minutes left, the 15-minute-vol random walk rating it at least "edge" above its ask, re-entering every 15 s up
to 8 a side, skipping 22-23 UTC, with the Dec 7 rules on every row but the first: no entry with BTC in the top fifth of its hour's
range against the trade, and the stake doubled on a strong turn (3+ minute closes toward the side, bottom fifth of the range the
trade's way, or 15-minute vol under 0.8 of the hour's). Profit is $5 a trade after the fee, $10 on a strong turn. The live
constants are marked, and so is the row the bot runs on paper as comeback8 (8c of edge, since Dec 7): the book above shows how
the two compare on real windows. The first row is the Dec 6 live rule without the skip and stake rules, for the before and after.

${scanTable}

Ranked by profit per entry; rows with under 100 entries in either half sink to the bottom whatever they show. A neighbour that beats
the live row on train, test and the last 7 days together is worth a paper rule. One that wins only the last 7 days is noise.

## Every rule in rules.json, re-scored

${ruleTable}

Built in ${((Date.now() - t0) / 1000).toFixed(0)} s.
`;
fs.writeFileSync(dir + 'REPORT.md', report);
console.log(`${now} learn: ${cov.quotes} quotes, ${cov.windows} windows | ${refreshNote.replace(/\n/g, '; ')} | ${((Date.now() - t0) / 1000).toFixed(0)} s`);
