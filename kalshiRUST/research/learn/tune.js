// Hermes's tune gate. Hermes proposes constants for its paper rule (the bot's rule "hermes"); this replays them over the
// harness, and only a proposal that passes the gates is written to the file the bot reads at the start of every window.
//   node tune.js < proposal.json    {"params": {...}, "why": "one line"}: score, gate, write if accepted
//   node tune.js status             the tune in force, its paper record by tune version, and the last proposals
// Nothing here touches real money: the bot's rule is paper only and clamps every value again when it reads the file.
const fs = require('fs');
const bt = require('./backtest.js');
const dir = __dirname + '/';
const OUT = process.env.HERMES_TUNE_OUT || '/var/lib/kalshirust-hermes/tune.json';
const TRADES = (process.env.KR_CALIB_DIR || '/var/lib/kalshirust') + '/trades.jsonl';
const LOG = dir + 'tune.log';
const HOLD_HOURS = 3; // an accepted tune holds this long, so each version collects paper trades before the next
const BOUNDS = { min_edge_c: [5, 25], min_ask_c: [5, 30], max_ask_c: [15, 60], min_secs: [60, 400], max_secs: [200, 840], cap_per_side: [1, 12], skip_range_pos: [0.5, 1.01], strong_mult: [1, 3] };
const GATES = { minEntries: 100, minPerFive: 0.5 };

function validate(input) {
  const p = input && input.params; const errs = [];
  if (!p || typeof p !== 'object') return { errs: ['no "params" object'] };
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(BOUNDS)) { const v = p[k]; if (typeof v !== 'number' || !isFinite(v) || v < lo || v > hi) errs.push(`${k} must be a number from ${lo} to ${hi}`); else out[k] = v; }
  out.cap_per_side = Math.floor(out.cap_per_side || 0);
  out.need_turn = p.need_turn !== false;
  const qh = p.quiet_hours == null ? [] : p.quiet_hours;
  if (!Array.isArray(qh) || qh.length > 12 || qh.some((h) => !Number.isInteger(h) || h < 0 || h > 23)) errs.push('quiet_hours must be up to 12 UTC hours, 0 to 23'); else out.quiet_hours = [...new Set(qh)].sort((a, b) => a - b);
  if (out.max_ask_c <= out.min_ask_c) errs.push('max_ask_c must be above min_ask_c');
  if (out.max_secs <= out.min_secs) errs.push('max_secs must be above min_secs');
  for (const k of Object.keys(p)) if (!(k in BOUNDS) && k !== 'need_turn' && k !== 'quiet_hours') errs.push(`unknown param ${k}`);
  return { params: out, errs };
}

// The bot's comeback rule with these constants: $5 a trade (times strong_mult on a strong turn), bought `slip` cents above the ask.
function replay(p, quotes, slip) {
  const byT = new Map(); for (const q of quotes) { if (!byT.has(q.ticker)) byT.set(q.ticker, []); byT.get(q.ticker).push(q); } for (const a of byT.values()) a.sort((x, y) => x.t - y.t);
  const part = () => ({ n: 0, w: 0, p: 0, stake: 0 }); const g = { train: part(), test: part(), recent: part() }; const byDay = {}; const byWin = {};
  const quiet = new Set(p.quiet_hours);
  for (const [tk, arr] of byT) { let last = -1e9; const cnt = { yes: 0, no: 0 };
    for (const q of arr) { if (q.rem < p.min_secs || q.rem > p.max_secs || q.t - last < 15 || quiet.has(q.hour)) continue;
      const remMin = Math.max(q.rem / 60, 0.25); const z = q.vol15 > 0 ? q.d / (q.vol15 * Math.sqrt(remMin)) : (q.d > 0 ? 9 : -9); const pu = bt.Phi(z) * 100; let s = null;
      const band = (a) => a >= p.min_ask_c && a <= p.max_ask_c;
      if (band(q.ya) && pu - q.ya >= p.min_edge_c && (!p.need_turn || q.r1 > 0)) s = 'yes'; else if (band(q.na) && 100 - pu - q.na >= p.min_edge_c && (!p.need_turn || q.r1 < 0)) s = 'no';
      if (!s) continue; const pos = s === 'yes' ? q.rangepos : 1 - q.rangepos;
      if (cnt[s] >= p.cap_per_side || pos >= p.skip_range_pos) continue; cnt[s]++; last = q.t;
      const strong = (s === 'yes' ? q.streak : -q.streak) >= 3 || pos < 0.2 || (q.vol60 > 0 && q.vol15 / q.vol60 < 0.8);
      const dollars = 5 * (strong ? p.strong_mult : 1); const price = ((s === 'yes' ? q.ya : q.na) + slip) / 100; if (!(price > 0 && price < 1)) continue;
      const n = Math.max(Math.floor(dollars / price), 1); const fee = Math.ceil(7 * price * (1 - price) * n) / 100; const win = s === 'yes' ? q.yesWon : !q.yesWon; const x = (win ? n * (1 - price) : -n * price) - fee;
      for (const h of [q.train ? g.train : g.test, ...(q.recent ? [g.recent] : [])]) { h.n++; h.w += win; h.p += x; h.stake += n * price; }
      const d = new Date(q.t * 1000).toISOString().slice(0, 10); byDay[d] = (byDay[d] || 0) + x; byWin[tk] = (byWin[tk] || 0) + x; } }
  const days = Object.values(byDay); const wins = Object.values(byWin);
  return { ...g, daysPos: days.filter((d) => d > 0).length, days: days.length, worstWindow: wins.length ? Math.min(...wins) : 0 };
}
const perFive = (h) => (h.stake > 0 ? (h.p / h.stake) * 5 : 0);
const line = (h) => `${h.n}t ${h.n ? Math.round(100 * h.w / h.n) : 0}% ${h.p >= 0 ? '+' : ''}$${h.p.toFixed(0)} (${perFive(h) >= 0 ? '+' : ''}$${perFive(h).toFixed(2)} per $5 staked)`;
function gate(r) {
  const fails = [];
  for (const k of ['train', 'test']) { if (r[k].n < GATES.minEntries) fails.push(`${k} has ${r[k].n} entries, needs ${GATES.minEntries}`); if (perFive(r[k]) < GATES.minPerFive) fails.push(`${k} makes $${perFive(r[k]).toFixed(2)} per $5 staked at +1c, needs $${GATES.minPerFive.toFixed(2)}`); }
  if (r.recent.p <= 0) fails.push(`the last ${bt.RECENT_DAYS} days lose $${(-r.recent.p).toFixed(0)} at +1c`);
  return fails;
}

const readLog = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const current = () => { try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { return null; } };
const stamp = (d) => d.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');

function status() {
  const cur = current(); const log = readLog(); const out = [];
  if (!cur) out.push('No tune in force: the bot is not running the hermes paper rule. Send one with `tune`.');
  else { const held = (Date.now() / 1000 - cur.accepted_ts) / 3600;
    out.push(`**Tune in force:** ${cur.version}, accepted ${new Date(cur.accepted_ts * 1000).toISOString().slice(0, 16)}Z (${held.toFixed(1)} h ago; a new tune can replace it after ${HOLD_HOURS} h).`, `Params: \`${JSON.stringify(cur.params)}\``, `Why: ${cur.why || '-'}`, `Replay at +1c when accepted: train ${cur.replay.train} | test ${cur.replay.test} | last 7 days ${cur.replay.recent}`); }
  // the paper record of the hermes rule, by tune version, with the live comeback rule and comeback8 beside it
  const rows = {}; let firstHermes = Infinity; let trades = [];
  try { trades = fs.readFileSync(TRADES, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((t) => t && t.pnl != null && typeof t.note === 'string'); } catch { /* no log yet */ }
  for (const t of trades) { const m = t.note.match(/^paper hermes \| tune ([\w-]+)/); if (m) firstHermes = Math.min(firstHermes, t.close_ts); }
  const add = (k, t) => { const g = (rows[k] = rows[k] || { n: 0, w: 0, p: 0, windows: new Set() }); g.n++; g.w += t.pnl > 0; g.p += t.pnl; g.windows.add(t.ticker); };
  for (const t of trades) { const m = t.note.match(/^paper hermes \| tune ([\w-]+)/); if (m) add('hermes tune ' + m[1], t); else if (t.close_ts >= firstHermes && /^(paper )?comeback \|/.test(t.note)) add('comeback (the live rule), same period', t); else if (t.close_ts >= firstHermes && /^paper comeback8 \|/.test(t.note)) add('comeback8, same period', t); }
  out.push('', '| paper record | entries | windows | won | profit at the ask |', '|---|---|---|---|---|');
  if (!Object.keys(rows).length) out.push('| no settled hermes entries yet | | | | |');
  for (const [k, g] of Object.entries(rows)) out.push(`| ${k} | ${g.n} | ${g.windows.size} | ${Math.round(100 * g.w / g.n)}% | ${g.p >= 0 ? '+' : ''}$${g.p.toFixed(2)} |`);
  const since = cur ? log.filter((l) => l.ts > cur.accepted_ts).length : log.length;
  out.push('', `Proposals scored: ${log.length} in all, ${log.filter((l) => l.accepted).length} accepted, ${since} since the tune in force. Every proposal is one more look at the same replay data, so the paper record above is the test that counts: judge a tune on 100+ settled entries, not on its replay.`);
  for (const l of log.slice(-5)) out.push(`- ${new Date(l.ts * 1000).toISOString().slice(0, 16)}Z ${l.accepted ? 'ACCEPTED' : 'rejected'}: ${JSON.stringify(l.params)}${l.fails && l.fails.length ? ' | ' + l.fails.join('; ') : ''}`);
  return out.join('\n');
}

function propose(text) {
  let input; try { input = JSON.parse(text); } catch (e) { console.log('REJECTED: not JSON (' + e.message + ')'); return 2; }
  const { params, errs } = validate(input);
  if (errs.length) { console.log('REJECTED before scoring:\n- ' + errs.join('\n- ') + '\nBounds: ' + JSON.stringify(BOUNDS) + ', need_turn true|false, quiet_hours [UTC hours]'); return 2; }
  const why = String(input.why || '').replace(/[^\x20-\x7e]/g, ' ').slice(0, 300);
  const quotes = bt.load({}); const at0 = replay(params, quotes, 0); const r = replay(params, quotes, 1); const fails = gate(r);
  const cur = current(); const heldH = cur ? (Date.now() / 1000 - cur.accepted_ts) / 3600 : Infinity;
  if (!fails.length && cur && JSON.stringify(cur.params) === JSON.stringify(params)) fails.push('identical to the tune in force');
  if (!fails.length && heldH < HOLD_HOURS) fails.push(`passes the replay gates, but the tune in force has held ${heldH.toFixed(1)} h of its ${HOLD_HOURS} h: send it again after that`);
  const accepted = !fails.length; const now = new Date();
  console.log(`Params: ${JSON.stringify(params)}`);
  console.log(`At the ask:  train ${line(at0.train)} | test ${line(at0.test)} | last ${bt.RECENT_DAYS} days ${line(at0.recent)}`);
  console.log(`At +1c:      train ${line(r.train)} | test ${line(r.test)} | last ${bt.RECENT_DAYS} days ${line(r.recent)}`);
  console.log(`Days positive ${r.daysPos}/${r.days}, worst window $${r.worstWindow.toFixed(0)} (at +1c).`);
  if (accepted) { const doc = { version: stamp(now), accepted_ts: Math.floor(now / 1000), params, why, replay: { train: line(r.train), test: line(r.test), recent: line(r.recent) } };
    fs.writeFileSync(OUT + '.tmp', JSON.stringify(doc)); fs.renameSync(OUT + '.tmp', OUT);
    console.log(`ACCEPTED as tune ${doc.version}: the bot's hermes paper rule uses it from the next 15-minute window.`); } else console.log('REJECTED, nothing changed:\n- ' + fails.join('\n- '));
  fs.appendFileSync(LOG, JSON.stringify({ ts: Math.floor(now / 1000), params, why, accepted, fails, train: line(r.train), test: line(r.test), recent: line(r.recent) }) + '\n');
  return accepted ? 0 : 1;
}

module.exports = { status, replay, validate, gate, BOUNDS };
if (require.main === module) {
  if (process.argv[2] === 'status') console.log(status());
  else process.exit(propose(fs.readFileSync(0, 'utf8')));
}
