// After every loss (Dec 24, the owner: "scour the data for reasons why we lost after every loss and suggest changes to
// prevent those losses"). Cron on the Hermes box runs this every 10 minutes. For each settled losing bot trade it has not
// seen yet (real or paper), it builds the trade's chart at entry, the path afterwards, and the closest comparable trades
// from the 30-day record, asks Claude for the cause and ONE concrete change, and saves the answer. Suggestions only:
// nothing here changes the bot. The newest ones are posted to the HUD's Hermes section; all are kept in postmortem/.
//   node postmortem.js           analyse new losses (max 6 a run)
//   node postmortem.js --dry     print the briefing for the newest unseen loss, call nothing
// Env: ANTHROPIC_API_KEY, PANEL_CLAUDE_MODEL (claude-fable-5-2), FINDINGS_CMD (ssh kalshi-bot findings), REVIEWS_URL
const fs = require('fs');
const { execSync } = require('child_process');
const dir = __dirname + '/';
const DRY = process.argv.includes('--dry');
const URL = process.env.REVIEWS_URL || 'https://www.vitaegis.com/api/kalshirust/reviews?days=30';
const STATE = dir + 'postmortem/seen.json', LOG = dir + 'postmortem/postmortems.jsonl';
const FIELDS = ['secs_left', 'price_c', 'lead_pct', 'z', 'move60', 'move180', 'move300', 'range15', 'flow60', 'book_imb', 'imb25', 'ofi60', 'k_depth'];
const usd = (c) => (c < 0 ? '-' : '+') + '$' + (Math.abs(c || 0) / 100).toFixed(2);
const f = (r, k, d = 2) => (r[k] == null ? '-' : (+r[k]).toFixed(d));
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };

const desc = (r) => `${r.entry_at.slice(5, 16)}Z ${r.account} ${r.rule} ${r.side} @${r.price_c}c ${r.secs_left}s left, ${usd(r.pnl_cents)} | lead ${f(r, 'lead_pct', 3)}% z ${f(r, 'z')} | moves 60/180/300s ${f(r, 'move60', 3)}/${f(r, 'move180', 3)}/${f(r, 'move300', 3)}% | range15 ${f(r, 'range15')} flow60 ${f(r, 'flow60')} book ${f(r, 'book_imb')} imb25 ${f(r, 'imb25')} ofi60 ${f(r, 'ofi60')} kalshi depth ${f(r, 'k_depth')} | first against at ${r.first_against_secs ?? '-'}s, ${r.crosses} crosses, worst ${f(r, 'worst_pct', 3)}% | cause: ${r.cause}`;

function neighbours(loss, all) {
  const scale = FIELDS.map((k) => { const v = all.map((r) => r[k]).filter((x) => x != null); const m = v.reduce((s, x) => s + x, 0) / (v.length || 1); return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length || 1)) || 1; });
  const dist = (r) => FIELDS.reduce((s, k, i) => s + (r[k] == null || loss[k] == null ? 0 : ((r[k] - loss[k]) / scale[i]) ** 2), 0);
  const near = all.filter((r) => r.id !== loss.id && r.rule === loss.rule && r.side === loss.side).sort((a, b) => dist(a) - dist(b)).slice(0, 25);
  const won = near.filter((r) => r.won).length;
  return { line: `Closest 25 earlier ${loss.rule} ${loss.side} trades by chart: ${won} won, ${near.length - won} lost, ${usd(near.reduce((s, r) => s + (r.pnl_cents || 0), 0))}`, rows: near.slice(0, 8).map(desc).join('\n') };
}

const prompt = (loss, n, sameWindow) => `You review one LOSING trade of a bot that trades Kalshi's 15-minute Bitcoin up/down market (a $1 contract that pays if BTC closes the window above the strike; taker fees; fill = ask + 1c). The owner's goal is losses near zero, but he does NOT want more windows skipped (skipped windows are lost profit). Suggest fixes other than skipping: a different entry time, a price cap or better price, the other side, a smaller or staged size, a different confirmation before buying.

THE LOSS
${desc(loss)}
Other trades in the same window: ${sameWindow || 'none'}

${n.line}
Nearest examples:
${n.rows}

Say, using the fields above and real reasoning (distance to strike in sigmas, reflection-principle crossing risk, momentum vs reversal, order-flow and book imbalance, whether the price over-stated the win chance): 1) the most likely reason this one lost, and whether it was a loss the entry data could have warned about or plain variance; 2) ONE concrete change that would have prevented it, NOT a plain skip of the window: for example enter later or earlier (secs_left), cap the price, require a field to confirm (${FIELDS.join(', ')}) with a threshold, or cut the size; say how the 25 nearest trades would have fared under it. Never suggest more risk. If it was variance, say so.
Answer ONLY with JSON: {"why":"<=300 chars","avoidable":true|false,"change":"<=250 chars, or 'none: variance'","kind":"timing|price|side|size|confirmation|none"}`;

async function ask(p) {
  const key = process.env.ANTHROPIC_API_KEY; if (!key) throw new Error('no ANTHROPIC_API_KEY');
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: process.env.PANEL_CLAUDE_MODEL || 'claude-fable-5-2', max_tokens: 8000, messages: [{ role: 'user', content: p }] }) });
  if (!r.ok) throw new Error(`claude ${r.status} ${(await r.text()).slice(0, 160)}`);
  const t = (await r.json()).content.map((c) => c.text || '').join('');
  return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
}

async function main() {
  const res = await fetch(URL, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`reviews answered ${res.status}`);
  const all = (await res.json()).trades;
  const seen = new Set(readJson(STATE, []));
  let fresh = all.filter((r) => !r.won && r.pnl_cents != null && !seen.has(r.id)).sort((a, b) => a.entry_at.localeCompare(b.entry_at));
  if (!fresh.length) return console.log('no new losses');
  if (!seen.size) { fresh.slice(0, -6).forEach((r) => seen.add(r.id)); fresh = fresh.slice(-6); }
  fresh = fresh.slice(-6);
  fs.mkdirSync(dir + 'postmortem', { recursive: true });
  const done = [];
  for (const loss of fresh) {
    const sameWindow = all.filter((r) => r.id !== loss.id && r.ticker && r.ticker === loss.ticker).map((r) => `${r.rule} ${r.side} @${r.price_c}c ${r.won ? 'won' : 'lost'} ${usd(r.pnl_cents)}`).join('; ');
    const p = prompt(loss, neighbours(loss, all), sameWindow);
    if (DRY) { console.log(p); return; }
    try {
      const a = await ask(p);
      seen.add(loss.id);
      const row = { at: new Date().toISOString(), id: loss.id, trade: desc(loss), ...a };
      fs.appendFileSync(LOG, JSON.stringify(row) + '\n');
      done.push({ loss, a });
    } catch (e) { console.error(`loss ${loss.id}: ${e.message}`); }
  }
  fs.writeFileSync(STATE, JSON.stringify([...seen].slice(-3000)));
  if (!done.length) return;
  const recent = fs.readFileSync(LOG, 'utf8').trim().split('\n').slice(-6).map((l) => JSON.parse(l)).reverse();
  const items = recent.map((x) => ({ headline: `Loss ${x.trade.slice(0, 5)} ${x.trade.split(' ').slice(1, 4).join(' ')}: ${x.avoidable ? 'avoidable' : 'variance'}`.slice(0, 140), evidence: `${x.why} Suggest: ${x.change}`.slice(0, 500) }));
  console.log(items.map((i) => `${i.headline}\n  ${i.evidence}`).join('\n'));
  try { execSync(process.env.FINDINGS_CMD || 'ssh kalshi-bot findings', { input: JSON.stringify({ items }), timeout: 90_000 }); } catch (e) { console.error('findings post failed: ' + String(e.message).slice(0, 120)); }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
