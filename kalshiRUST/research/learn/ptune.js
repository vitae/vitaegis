// Hermes's gate for the LIVE pullback, and its findings for the HUD (Dec 8, the owner: "allow Hermes to make those
// changes on the fly"). Unlike tune.js this moves a real-money rule, so the bounds are the band the Dec 8 study found
// profitable, the gates use whole-day ranges over the whole record plus the last 3 days against what is in force, and an
// accepted tune holds 12 hours. The bot clamps every value again.
//   node ptune.js < proposal.json    {"params": {"lead_pct": 0.30, "max_ask_c": 90, "min_secs": 120}, "why": "one line"}
//   node ptune.js findings < f.json  {"items": [{"headline": "...", "evidence": "..."}]}: shown in the HUD's Hermes section
//   node ptune.js status             the tune in force, the last findings, the last proposals
const fs = require('fs');
const bt = require('./backtest.js');
const dir = __dirname + '/';
const OUTDIR = process.env.HERMES_OUT_DIR || '/var/lib/kalshirust-hermes/';
const OUT = OUTDIR + 'pullback.json', FIND = OUTDIR + 'findings.json', LOG = dir + 'ptune.log';
const HOLD_HOURS = 12, RECENT_DAYS = 3;
const BOUNDS = { lead_pct: [0.25, 0.45], max_ask_c: [80, 90], min_secs: [120, 300] };
const BUILT_IN = { lead_pct: 0.30, max_ask_c: 90, min_secs: 120 };
const GATES = { minTrades: 150, minWin: 0.88 };
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').slice(0, 13).replace('T', '-');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const log = (o) => fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...o }) + '\n');
const fee = (n, p) => Math.ceil(0.07 * n * p * (1 - p) * 100 - 1e-9) / 100;

function windows() {
  const quotes = bt.load();
  const L = fs.readFileSync(dir + 'candles.csv', 'utf8').trim().split('\n'); const H = L[0].split(','); const it = H.indexOf('ts'), ic = H.indexOf('close');
  const cl = new Map(); for (let i = 1; i < L.length; i++) { const c = L[i].split(','); cl.set(+c[it], +c[ic]); }
  const byT = new Map();
  for (const q of quotes) {
    const m = Math.floor(q.t / 60) * 60 - 60; let s = 0, n = 0; for (let k = 0; k < 30; k++) { const c = cl.get(m - 60 * k); if (c) { s += c; n++; } }
    q.sma = n >= 24 ? (q.spot / (s / n) - 1) * 100 : null;
    if (!byT.has(q.ticker)) byT.set(q.ticker, []); byT.get(q.ticker).push(q);
  }
  const out = []; for (const qs of byT.values()) { qs.sort((a, b) => a.t - b.t); out.push({ qs, day: Math.floor((qs[0].t + qs[0].rem) / 86400) }); }
  return out;
}

// The bot's SAFE pullback on these constants: a 75%+ read, 6 entries a window (9 on an 85%+ read), $10 and $15 entries
// bought 1c over the ask, BTC on its side of the 30-minute average, 0.25% past the strike with over 10 minutes left.
function replay(p, wins) {
  const days = new Map();
  for (const x of wins) {
    let held = null, last = null, n = 0;
    for (const q of x.qs) {
      if (q.rem < p.min_secs || q.rem > 870) continue;
      const need = q.rem > 600 ? Math.max(p.lead_pct, 0.25) : p.lead_pct;
      let side = null, cents = 0;
      if (q.ya >= 55 && q.ya <= p.max_ask_c && q.d >= need) { side = 'yes'; cents = q.ya; } else if (q.na >= 55 && q.na <= p.max_ask_c && -q.d >= need) { side = 'no'; cents = q.na; }
      if (!side) continue;
      const span = q.nearLo15 + q.nearHi15; if (!(span > 0)) continue;
      let pos = Math.min(1, Math.max(0, q.nearLo15 / span)); if (side === 'no') pos = 1 - pos; if (pos >= 0.9) continue;
      const sg = side === 'yes' ? 1 : -1; if (!(q.sma !== null && sg * q.sma >= 0)) continue;
      const price = cents / 100; const pYes = bt.Phi(q.z); const pr = side === 'yes' ? pYes : 1 - pYes; const ev = pr * 100 - cents - 7 * price * (1 - price);
      if ((held && held !== side) || pr < 0.75 || ev <= 0) continue;
      if (last !== null && !(q.t - last >= 15 && ev >= 1)) continue;
      if (n >= (pr >= 0.85 ? 9 : 6)) continue;
      last = q.t; n++; held = side;
      const fill = Math.min(0.99, price + 0.01); const c = Math.floor(5 * (pr >= 0.85 ? 3 : 2) / fill); const won = (side === 'yes') === q.yesWon;
      if (!days.has(x.day)) days.set(x.day, { n: 0, w: 0, pnl: 0 });
      const a = days.get(x.day); a.n++; a.w += won; a.pnl += c * (won ? 1 - fill : -fill) - fee(c, fill);
    }
  }
  return days;
}
function stats(p, wins, allDays) {
  const d = replay(p, wins); const get = (k) => d.get(k) || { n: 0, w: 0, pnl: 0 };
  const sum = (ds, f) => ds.reduce((s, k) => s + get(k)[f], 0);
  let seed = 20261208; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const bs = []; for (let b = 0; b < 1000; b++) { const s = allDays.map(() => allDays[Math.floor(rnd() * allDays.length)]); bs.push(sum(s, 'pnl') / allDays.length); } bs.sort((a, b) => a - b);
  const n = sum(allDays, 'n'), w = sum(allDays, 'w'), pnl = sum(allDays, 'pnl'); const per = allDays.map((k) => get(k).pnl);
  return { n, win: n ? w / n : 0, pnl, perDay: pnl / allDays.length, lo: bs[25], hi: bs[974], losingDays: per.filter((x) => x < 0).length, days: allDays.length, worstDay: Math.min(...per), recent: sum(allDays.slice(-RECENT_DAYS), 'pnl') };
}
const show = (s) => `${s.n} trades, ${(100 * s.win).toFixed(0)}% won, $${s.perDay.toFixed(1)} a day [${s.lo.toFixed(1)} to ${s.hi.toFixed(1)}], ${s.losingDays} losing days of ${s.days}, worst day $${s.worstDay.toFixed(0)}, last ${RECENT_DAYS} days $${s.recent.toFixed(0)}`;

function validate(input) {
  const p = input && input.params; const errs = []; const out = {};
  if (!p || typeof p !== 'object') return { errs: ['no "params" object'] };
  for (const [k, [lo, hi]] of Object.entries(BOUNDS)) { const v = p[k]; if (typeof v !== 'number' || !isFinite(v) || v < lo || v > hi) errs.push(`${k} must be a number from ${lo} to ${hi}`); else out[k] = Math.round(v * 100) / 100; }
  for (const k of Object.keys(p)) if (!(k in BOUNDS)) errs.push(`unknown param ${k}`);
  return { params: out, errs };
}
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const stdin = () => { try { return JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return null; } };

const cmd = process.argv[2];
if (cmd === 'status') {
  const cur = readJson(OUT); const f = readJson(FIND);
  console.log(cur ? `pullback tune in force: ${cur.version} ${JSON.stringify(cur.params)} since ${cur.at} (${cur.why})` : `no pullback tune: the bot runs its built-in ${JSON.stringify(BUILT_IN)}`);
  console.log(f ? `findings on the HUD: ${f.version}, ${f.items.length} items` : 'no findings published yet');
  let lines = []; try { lines = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).slice(-6); } catch {}
  for (const l of lines) console.log(l.slice(0, 400));
} else if (cmd === 'findings') {
  const input = stdin(); const items = (input && Array.isArray(input.items) ? input.items : []).map((i) => ({ headline: clean(i && i.headline, 140), evidence: clean(i && i.evidence, 500) })).filter((i) => i.headline).slice(0, 8);
  if (!items.length) { console.log('REJECTED: send {"items": [{"headline": "...", "evidence": "..."}]} with 1 to 8 items'); process.exit(1); }
  const version = stamp(); fs.writeFileSync(FIND, JSON.stringify({ version, at: new Date().toISOString(), items }));
  log({ findings: version, items: items.length });
  console.log(`PUBLISHED ${items.length} findings as ${version}; the HUD shows them from the next 15-minute window`);
} else {
  const input = stdin(); const { params, errs } = validate(input); const why = clean(input && input.why, 200);
  if (errs.length) { console.log('REJECTED: ' + errs.join('; ')); process.exit(1); }
  const cur = readJson(OUT);
  if (cur && cur.at && Date.now() - Date.parse(cur.at) < HOLD_HOURS * 3600e3) { console.log(`REJECTED: tune ${cur.version} holds ${HOLD_HOURS} hours from ${cur.at}`); log({ rejected: 'hold', params }); process.exit(1); }
  const wins = windows(); const allDays = [...new Set(wins.map((w) => w.day))].sort((a, b) => a - b);
  const s = stats(params, wins, allDays); const now = stats(cur ? cur.params : BUILT_IN, wins, allDays);
  const side = [-0.05, 0.05].map((d) => ({ ...params, lead_pct: Math.round((params.lead_pct + d) * 100) / 100 })).map((p) => ({ p, s: stats(p, wins, allDays) }));
  const fails = [];
  if (s.n < GATES.minTrades) fails.push(`${s.n} trades, needs ${GATES.minTrades}`);
  if (s.win < GATES.minWin) fails.push(`${(100 * s.win).toFixed(0)}% won, needs ${100 * GATES.minWin}%`);
  if (!(s.lo > 0)) fails.push(`the low end of its range is $${s.lo.toFixed(1)} a day, needs to be above zero`);
  for (const x of side) if (!(x.s.pnl > 0)) fails.push(`the neighbour at ${x.p.lead_pct}% loses $${(-x.s.pnl).toFixed(0)}`);
  if (s.recent < now.recent - 1e-9) fails.push(`over the last ${RECENT_DAYS} days it made $${s.recent.toFixed(0)}, less than the $${now.recent.toFixed(0)} of what is in force`);
  console.log('proposal:      ' + show(s));
  console.log('in force now:  ' + show(now));
  for (const x of side) console.log(`lead ${x.p.lead_pct.toFixed(2)}%:    ` + show(x.s));
  if (fails.length) { console.log('REJECTED: ' + fails.join('; ')); log({ rejected: fails, params, why }); process.exit(1); }
  const version = stamp(); fs.writeFileSync(OUT, JSON.stringify({ version, at: new Date().toISOString(), params, why, replay: show(s) }));
  log({ accepted: version, params, why, replay: show(s) });
  console.log(`ACCEPTED as ${version}: the bot's real pullback uses it from the next 15-minute window and holds it ${HOLD_HOURS} hours`);
}
