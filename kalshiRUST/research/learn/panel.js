// Two-model review panel for Hermes (Dec 23, the owner: "have gemini and claude use the bitcoin chart data with the
// hermes reviews to optimize our bot"). Hermes runs it after its loss review. It builds one briefing (loss review from
// /api/kalshirust/reviews, plus the BTC chart regime from candles.csv), asks Claude and Gemini the same question
// separately, and writes both answers to panel/. Paper only: a skip is submitted only when BOTH models propose the same
// rule on the same fields, and it still has to pass skip.js's day-split gate. Real money is never changed here.
//   node panel.js            run, write panel/<stamp>.md, submit agreed skips and the findings
//   node panel.js --dry      run and write the file, submit nothing
// Env: ANTHROPIC_API_KEY, GEMINI_API_KEY (either missing = that model sits out and nothing is submitted),
//      PANEL_CLAUDE_MODEL (claude-fable-5-2), PANEL_GEMINI_MODEL (gemini-flash-latest),
//      SKIP_CMD (ssh kalshi-bot skip), FINDINGS_CMD (ssh kalshi-bot findings)
const fs = require('fs');
const { execSync } = require('child_process');
const dir = __dirname + '/';
const DRY = process.argv.includes('--dry');
const URL = process.env.REVIEWS_URL || 'https://www.vitaegis.com/api/kalshirust/reviews?days=30';
const FIELDS = ['secs_left', 'price_c', 'lead_pct', 'z', 'move60', 'move180', 'move300', 'range15', 'flow60', 'book_imb', 'imb25', 'ofi60', 'k_depth'];
const usd = (c) => (c < 0 ? '-' : '+') + '$' + (Math.abs(c) / 100).toFixed(2);
const pct = (x) => (x == null ? '-' : (x * 100).toFixed(0) + '%');

function chartRegime() {
  let rows;
  try { rows = fs.readFileSync(dir + 'candles.csv', 'utf8').trim().split('\n').slice(-60 * 24 * 7).map((l) => l.split(',').map(Number)); } catch { return 'no candles.csv here'; }
  const close = rows.map((r) => r[4]).filter(Number.isFinite);
  if (close.length < 200) return 'too few candles';
  const rets = close.slice(1).map((c, i) => Math.log(c / close[i]));
  const sd = (a) => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); };
  const vol = (n) => sd(rets.slice(-n)) * Math.sqrt(n) * 100;
  const quart = [...Array(Math.floor(rets.length / 15))].map((_, i) => sd(rets.slice(i * 15, i * 15 + 15)) * Math.sqrt(15) * 100).sort((a, b) => a - b);
  const q = (p) => quart[Math.floor(p * (quart.length - 1))].toFixed(3);
  const last = close[close.length - 1], ago = (n) => ((last / close[close.length - 1 - n] - 1) * 100).toFixed(2);
  const hi = Math.max(...close.slice(-60)), lo = Math.min(...close.slice(-60));
  return `BTC ${last.toFixed(0)}; moves 5/15/60/240 min ${ago(5)}/${ago(15)}/${ago(60)}/${ago(240)}%; ` +
    `15-min sigma now ${vol(15).toFixed(3)}%, last hour ${vol(60).toFixed(3)}%, week median ${q(0.5)}% (p10 ${q(0.1)}, p90 ${q(0.9)}); ` +
    `position in the last hour's range ${(((last - lo) / (hi - lo || 1)) * 100).toFixed(0)}%`;
}

async function briefing() {
  const res = await fetch(URL, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`reviews answered ${res.status}`);
  const all = (await res.json()).trades;
  const by = new Map();
  for (const r of all) {
    const k = `${r.account} | ${r.rule}`, v = by.get(k) || { n: 0, w: 0, pnl: 0, p: 0 };
    v.n++; v.w += r.won ? 1 : 0; v.pnl += r.pnl_cents || 0; v.p += r.price_c; by.set(k, v);
  }
  const table = [...by.entries()].sort((a, b) => a[1].pnl - b[1].pnl)
    .map(([k, v]) => `${k}: ${v.n} trades, ${pct(v.w / v.n)} won vs ${(v.p / v.n).toFixed(0)}c average price, ${usd(v.pnl)}`).join('\n');
  const since = Date.now() - 2 * 86_400_000;
  const f = (r, k, d = 2) => (r[k] == null ? '-' : (+r[k]).toFixed(d));
  const losses = all.filter((r) => !r.won && Date.parse(r.entry_at) > since).slice(-60)
    .map((r) => `${r.entry_at.slice(5, 16)} ${r.account} ${r.rule} ${r.side} @${r.price_c}c ${r.secs_left}s ${usd(r.pnl_cents || 0)} lead ${f(r, 'lead_pct', 3)}% z ${f(r, 'z')} mv60/180/300 ${f(r, 'move60', 3)}/${f(r, 'move180', 3)}/${f(r, 'move300', 3)} r15 ${f(r, 'range15')} flow ${f(r, 'flow60')} ofi ${f(r, 'ofi60')} crosses ${r.crosses} ${r.cause}`).join('\n');
  return `RULES, 30 days (account | rule):\n${table}\n\nCHART NOW: ${chartRegime()}\n\nLOSSES, last 2 days (side-signed fields, positive = the trade's way):\n${losses || 'none'}`;
}

const PROMPT = (b) => `You advise a bot that trades Kalshi's 15-minute Bitcoin up/down market (KXBTC15M). A contract pays $1 if BTC closes the window above the strike. Fees are taker-only; the fill is the ask plus 1c. Hermes has reviewed the losing trades. Your job: use the chart data and the reviews to say how to lose less and earn more.

Use real day-trader pattern reasoning (momentum vs mean reversion by regime, range extremes, volatility compression and expansion, order-flow and book imbalance, failed breakouts) and real math (the probability BTC finishes past the strike is about N(d), d = distance / (sigma * sqrt(time left)); the reflection principle for crossing risk near the strike; calibration of the price against realised win rates; Kelly sizing; multiple-testing, because the best of many cuts is luck). Respect these rules: a skip rather than a loss is always acceptable; no claim without counts; paper skips only, the gate rejects anything that did not lose on both earlier and later days.

${b}

Answer with ONLY this JSON (no code fences, no prose, keep it under 1500 words):
{"findings":[{"headline":"<=140 chars, numbers first","evidence":"<=400 chars, counts and ranges"}],
 "skips":[{"skip":{"id":"short-id","rule":"<rule name as above or *>","when":[{"field":"<one of ${FIELDS.join(', ')}>","op":"<" or ">","value":0}]},"why":"one line"}]}
3 to 6 findings. The owner does not want more windows skipped (skipped windows are lost profit): prefer findings about entry timing, price, side or size, and propose a skip only when it is overwhelming.`;

async function retry(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (i >= 3 || !/ (429|500|502|503|529) /.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 15000 * (i + 1))); }
  }
}

async function claude(prompt) {
  const key = process.env.ANTHROPIC_API_KEY; if (!key) return null;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: process.env.PANEL_CLAUDE_MODEL || 'claude-fable-5-2', max_tokens: 16000, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!r.ok) throw new Error(`claude ${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).content.map((c) => c.text || '').join('');
}

async function gemini(prompt) {
  const key = process.env.GEMINI_API_KEY; if (!key) return null;
  const m = process.env.PANEL_GEMINI_MODEL || 'gemini-flash-latest';
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
    method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } }),
  });
  if (!r.ok) throw new Error(`gemini ${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') ?? '';
}

function parse(text) {
  if (text == null) return null;
  try { const o = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); return { findings: Array.isArray(o.findings) ? o.findings : [], skips: Array.isArray(o.skips) ? o.skips : [] }; } catch { return { findings: [], skips: [], bad: true }; }
}

// Same rule and the same set of fields on the same sides of each threshold.
const shape = (s) => `${String(s.skip?.rule || '').toLowerCase()}|${(s.skip?.when || []).map((c) => c.field + c.op).sort().join(',')}`;
function agreed(a, b) {
  const bs = new Map((b?.skips || []).map((s) => [shape(s), s]));
  return (a?.skips || []).filter((s) => s.skip?.when?.length && bs.has(shape(s))).map((s) => {
    const o = bs.get(shape(s));
    return { ...s, skip: { ...s.skip, when: s.skip.when.map((c) => { const m = o.skip.when.find((x) => x.field === c.field && x.op === c.op); return { ...c, value: Math.abs(+m.value) < Math.abs(+c.value) ? +m.value : +c.value }; }) } };
  });
}

const run = (cmd, input) => { try { return execSync(cmd, { input, encoding: 'utf8', timeout: 240_000 }).trim(); } catch (e) { return 'FAILED: ' + String(e.stderr || e.message).slice(0, 300); } };

async function main() {
  const prompt = PROMPT(await briefing());
  const [c, g] = await Promise.allSettled([retry(() => claude(prompt)), retry(() => gemini(prompt))]);
  const errs = [c, g].filter((x) => x.status === 'rejected').map((x) => String(x.reason.message));
  const A = c.status === 'fulfilled' ? parse(c.value) : null, B = g.status === 'fulfilled' ? parse(g.value) : null;
  const both = A && B && !A.bad && !B.bad;
  const hit = both && process.env.PANEL_SUBMIT_SKIPS === '1' ? agreed(A, B) : [];
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13).replace('T', '-');
  const sec = (name, x) => `## ${name}\n` + (!x ? 'sat out (no key or call failed)\n' : x.bad ? 'unreadable answer\n' : x.findings.map((f) => `- ${f.headline}: ${f.evidence}`).join('\n') + '\n' + x.skips.map((s) => `- skip proposed: ${JSON.stringify(s.skip)} (${s.why})`).join('\n') + '\n');
  let out = `# Panel ${stamp}${DRY ? ' (dry)' : ''}\n\n${sec('Claude', A)}\n${sec('Gemini', B)}\n## Agreed skips\n${hit.length ? hit.map((s) => JSON.stringify(s.skip)).join('\n') : 'none'}\n`;
  if (errs.length) out += `\nErrors: ${errs.join(' | ')}\n`;
  if (!DRY && both) {
    for (const s of hit) out += `\nskip gate: ${run(process.env.SKIP_CMD || 'ssh kalshi-bot skip', JSON.stringify({ skip: s.skip, why: ('Claude+Gemini: ' + s.why).slice(0, 200) }))}\n`;
    const items = [...A.findings.slice(0, 3).map((f) => ({ headline: ('Claude: ' + f.headline).slice(0, 140), evidence: String(f.evidence).slice(0, 500) })),
      ...B.findings.slice(0, 3).map((f) => ({ headline: ('Gemini: ' + f.headline).slice(0, 140), evidence: String(f.evidence).slice(0, 500) }))];
    out += `findings: ${run(process.env.FINDINGS_CMD || 'ssh kalshi-bot findings', JSON.stringify({ items }))}\n`;
  }
  fs.mkdirSync(dir + 'panel', { recursive: true });
  fs.writeFileSync(dir + `panel/${stamp}.md`, out);
  console.log(out);
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { parse, agreed, shape, chartRegime };
