// Hermes's loss review (Dec 10, the owner: "have Hermes study why a trade loses and correct the losses and turn them
// into wins"). The reviews come from https://www.vitaegis.com/api/kalshirust/reviews: every settled bot trade with the
// chart at entry, what BTC did afterwards and a cause for each loss. A skip is a set of entry conditions under which the
// $1,000 paper account stops buying a rule; it is accepted only when the trades it would have skipped lost money on
// both halves of the record (earlier days, later days), at the neighbouring thresholds too, and not less in the last
// 3 days. Accepted skips go to skips.json, which the bot reads at every paper entry. Real money is the owner's call.
//   node skip.js losses               the loss review: causes by rule, and every loss of the last 24 hours
//   node skip.js < proposal.json      {"skip": {"id", "rule", "when": [{"field", "op", "value"}]}, "why": "one line"}
//   node skip.js remove < r.json      {"id": "...", "why": "one line"}
//   node skip.js status               skips in force, the last proposals, how many were tried in 7 days
const fs = require('fs');
const dir = __dirname + '/';
const OUTDIR = process.env.HERMES_OUT_DIR || '/var/lib/kalshirust-hermes/';
const OUT = OUTDIR + 'skips.json', LOG = dir + 'skip.log';
const URL = process.env.REVIEWS_URL || 'https://www.vitaegis.com/api/kalshirust/reviews?days=30';
const FIELDS = ['secs_left', 'price_c', 'lead_pct', 'z', 'move60', 'move180', 'move300', 'range15', 'flow60', 'book_imb', 'imb25', 'ofi60', 'k_depth'];
const GATES = { minPerHalf: 20, recentDays: 3, holdDays: 7, maxSkips: 8, maxPerHour: 3 };
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').slice(0, 13).replace('T', '-');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const log = (o) => fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...o }) + '\n');
const logLines = () => { try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const day = (r) => r.entry_at.slice(0, 10);
const roi = (r) => (r.stake_cents > 0 ? (r.pnl_cents || 0) / r.stake_cents : 0);
const usd = (c) => (c < 0 ? '-' : '+') + '$' + (Math.abs(c) / 100).toFixed(2);

async function reviews() {
  const res = await fetch(URL, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`reviews answered ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body.trades)) throw new Error('reviews: no trades array');
  return body.trades;
}

function inForce(now = Date.now()) {
  const f = readJson(OUT);
  return { version: f?.version ?? null, skips: (f?.skips ?? []).filter((k) => k.expires_ts * 1000 > now) };
}

function clean(skip) {
  if (!skip || typeof skip.rule !== 'string' || !Array.isArray(skip.when) || !skip.when.length || skip.when.length > 3) return null;
  const when = skip.when.map((c) => ({ field: c?.field, op: c?.op === '<' || c?.op === '<=' ? '<' : c?.op === '>' || c?.op === '>=' ? '>' : null, value: Number(c?.value) }));
  if (when.some((c) => !FIELDS.includes(c.field) || !c.op || !Number.isFinite(c.value))) return null;
  const id = String(skip.id || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 24) || 'skip-' + stamp();
  return { id, rule: skip.rule.trim().toLowerCase().slice(0, 40), when };
}

const covers = (rule) => (r) => rule === '*' || r.rule.toLowerCase() === rule;
const hits = (when) => (r) => when.every((c) => r[c.field] != null && (c.op === '<' ? r[c.field] < c.value : r[c.field] > c.value));

function stats(rows) {
  const n = rows.length, won = rows.filter((r) => r.won).length, pnl = rows.reduce((s, r) => s + (r.pnl_cents || 0), 0);
  return { n, win: n ? won / n : null, pnl, roi: n ? rows.reduce((s, r) => s + roi(r), 0) / n : null };
}
const line = (s) => `${s.n} trades, ${s.win == null ? '-' : Math.round(s.win * 100) + '%'} won, ${usd(s.pnl)}, ${s.roi == null ? '-' : (s.roi * 100).toFixed(1) + '%'} a trade`;

// The day-split gate. The trades the skip would have removed must lose on the earlier days and on the later days, do
// worse a dollar staked than the trades kept (win rate alone misleads: cheaper sides win less and pay more), lose at the thresholds either side, and not make money in the last 3 days.
function gate(skip, all) {
  const pop = all.filter(covers(skip.rule)).filter((r) => skip.when.every((c) => r[c.field] != null));
  const days = [...new Set(pop.map(day))].sort();
  const cut = days[Math.floor(days.length / 2)];
  const halves = [pop.filter((r) => day(r) < cut), pop.filter((r) => day(r) >= cut)];
  const recentFrom = days[Math.max(0, days.length - GATES.recentDays)];
  const out = { days: days.length, halves: [], fails: [] };
  halves.forEach((h, i) => {
    const s = stats(h.filter(hits(skip.when))), k = stats(h.filter((r) => !hits(skip.when)(r)));
    out.halves.push({ label: i ? `from ${cut}` : `before ${cut}`, skipped: line(s), kept: line(k) });
    if (s.n < GATES.minPerHalf) out.fails.push(`half ${i + 1}: ${s.n} trades skipped, needs ${GATES.minPerHalf}`);
    else {
      if (!(s.roi < 0)) out.fails.push(`half ${i + 1}: the skipped trades made money`);
      if (k.n >= 10 && !(s.roi < k.roi)) out.fails.push(`half ${i + 1}: the skipped trades did no worse a trade than the kept ones`);
    }
  });
  out.neighbours = skip.when.flatMap((c, j) => [-1, 1].map((d) => {
    const step = Math.max(Math.abs(c.value) * 0.15, c.field === 'secs_left' ? 30 : c.field === 'price_c' ? 3 : 0.05);
    const when = skip.when.map((x, m) => (m === j ? { ...x, value: x.value + d * step } : x));
    const s = stats(pop.filter(hits(when)));
    if (!(s.n >= GATES.minPerHalf && s.roi < 0)) out.fails.push(`${c.field} ${c.op} ${+(c.value + d * step).toFixed(3)}: the skipped trades did not lose (${line(s)})`);
    return `${c.field} ${c.op} ${+(c.value + d * step).toFixed(3)}: ${line(s)}`;
  }));
  const recent = stats(pop.filter((r) => day(r) >= recentFrom).filter(hits(skip.when)));
  out.recent = `last ${GATES.recentDays} days skipped: ${line(recent)}`;
  if (recent.n >= 5 && recent.pnl > 0) out.fails.push('the skipped trades made money in the last 3 days');
  return out;
}

const tell = (s) => `${s.rule} when ${s.when.map((c) => `${c.field} ${c.op} ${c.value}`).join(' and ')}`;

function write(skips, why) {
  const version = stamp();
  fs.writeFileSync(OUT + '.tmp', JSON.stringify({ version, why, skips }, null, 1));
  fs.renameSync(OUT + '.tmp', OUT);
  return version;
}

async function losses() {
  const all = await reviews();
  const lost = all.filter((r) => !r.won);
  const by = new Map();
  for (const r of all) {
    const k = `${r.rule} | ${r.cause}`; const v = by.get(k) || { n: 0, pnl: 0 }; v.n++; v.pnl += r.pnl_cents || 0; by.set(k, v);
  }
  console.log(`LOSS REVIEW: ${all.length} settled trades in 30 days, ${lost.length} lost. Rule | cause: trades, profit`);
  [...by.entries()].sort((a, b) => a[1].pnl - b[1].pnl).forEach(([k, v]) => console.log(`  ${k}: ${v.n}, ${usd(v.pnl)}`));
  const since = Date.now() - 86_400_000;
  console.log('\nEvery loss of the last 24 hours (side-signed: positive = in the trade\'s favour):');
  for (const r of lost.filter((x) => Date.parse(x.entry_at) > since)) {
    const f = (k, d = 2) => (r[k] == null ? '-' : (+r[k]).toFixed(d));
    console.log(`  ${r.entry_at.slice(5, 16)} ${r.account} ${r.rule} ${r.side} @${r.price_c}c ${r.secs_left}s left ${usd(r.pnl_cents || 0)} | lead ${f('lead_pct', 3)}% z ${f('z')} | moves 60/180/300 s ${f('move60', 3)}/${f('move180', 3)}/${f('move300', 3)}% | range15 ${f('range15')} | flow60 ${f('flow60')} book ${f('book_imb')} imb25 ${f('imb25')} ofi60 ${f('ofi60')} kalshi ${f('k_depth')} | first against at ${r.first_against_secs ?? '-'}s, ${r.crosses} crosses, worst ${f('worst_pct', 3)}% | ${r.cause}`);
  }
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'losses') return losses();
  if (cmd === 'status') {
    const f = inForce();
    console.log(f.skips.length ? `skips in force (${f.version}):\n` + f.skips.map((k) => `  ${k.id}: ${tell(k)}, until ${new Date(k.expires_ts * 1000).toISOString().slice(0, 16)}Z`).join('\n') : 'no skips in force');
    const week = logLines().filter((l) => Date.parse(l.at) > Date.now() - 7 * 86_400_000 && l.proposal);
    console.log(`${week.length} proposals in the last 7 days (each one is another look at the same trades), ${week.filter((l) => l.accepted).length} accepted`);
    week.slice(-5).forEach((l) => console.log(`  ${l.at.slice(0, 16)} ${l.accepted ? 'ACCEPTED' : 'REJECTED'} ${l.proposal}${l.fails?.length ? ': ' + l.fails[0] : ''}`));
    return;
  }
  const input = JSON.parse(fs.readFileSync(0, 'utf8').slice(0, 4096) || '{}');
  const why = String(input.why || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 200);
  if (cmd === 'remove') {
    const f = inForce(); const keep = f.skips.filter((k) => k.id !== input.id);
    if (keep.length === f.skips.length) return console.log(`no skip ${input.id} in force`);
    const v = write(keep, `removed ${input.id}: ${why}`); log({ removed: input.id, why, version: v });
    return console.log(`REMOVED ${input.id}; the paper account stops skipping it from its next entry (${v})`);
  }
  const skip = clean(input.skip);
  if (!skip) { console.error('a skip needs a rule and 1 to 3 conditions of {field, op: "<" or ">", value}; fields: ' + FIELDS.join(', ')); process.exit(2); }
  if (!why) { console.error('say why in one line: the losses this answers'); process.exit(2); }
  const lastHour = logLines().filter((l) => l.proposal && Date.parse(l.at) > Date.now() - 3_600_000).length;
  if (lastHour >= GATES.maxPerHour) { console.log(`REJECTED: ${lastHour} proposals in the last hour; every try is another look at the same trades`); process.exit(1); }
  const g = gate(skip, await reviews());
  console.log(`${tell(skip)} on ${g.days} days of trades`);
  g.halves.forEach((h) => console.log(`  ${h.label}: skipped ${h.skipped} | kept ${h.kept}`));
  g.neighbours.forEach((n) => console.log(`  neighbour ${n}`));
  console.log(`  ${g.recent}`);
  const accepted = g.fails.length === 0;
  log({ proposal: tell(skip), id: skip.id, why, accepted, fails: g.fails, halves: g.halves });
  if (!accepted) { console.log('REJECTED:\n  ' + g.fails.join('\n  ')); process.exit(1); }
  const f = inForce();
  const rest = f.skips.filter((k) => k.id !== skip.id);
  if (rest.length >= GATES.maxSkips) { console.log(`REJECTED: ${GATES.maxSkips} skips already in force; remove one first`); process.exit(1); }
  const evidence = g.halves.map((h) => `${h.label} skipped ${h.skipped}`).join('; ');
  const v = write([...rest, { ...skip, why, evidence, expires_ts: Math.floor(Date.now() / 1000) + GATES.holdDays * 86400 }], `${why} | ${evidence}`);
  console.log(`ACCEPTED as ${skip.id} (${v}): the $1,000 paper account skips these entries from its next trade, for ${GATES.holdDays} days unless renewed. Real money is the owner's call.`);
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { gate, clean, hits };
