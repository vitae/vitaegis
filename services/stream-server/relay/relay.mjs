// Supervises one FFmpeg per enabled platform (copying the ingest stream, no re-encode), serves
// MediaMTX's HTTP auth hook and a token-protected /status for the vitaegis.com admin panel.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { authDecision, bitrateKbps, mask, resolveTargets, viewersFrom } from './targets.mjs';

const env = process.env;
const API = env.MEDIAMTX_API ?? 'http://mediamtx:9997';
const SRC = env.RELAY_SOURCE ?? 'rtsp://mediamtx:8554/live';
const INGEST_KEY = env.INGEST_KEY ?? '';
const STATUS_TOKEN = env.STREAM_STATUS_TOKEN ?? '';
const targets = resolveTargets(env);

const state = new Map(
  targets.map((t) => [
    t.name,
    {
      name: t.name,
      label: t.label,
      enabled: t.enabled,
      reason: t.reason,
      state: t.enabled ? 'waiting' : 'off',
      restarts: 0,
      since: null,
      lastError: null,
      proc: null,
      backoff: 5000,
    },
  ]),
);

let ingest = { online: false, bitrateKbps: 0, viewers: 0, since: null, readers: 0 };
let last = { bytes: null, at: 0 };
let wasOnline = false;

async function poll() {
  try {
    const r = await fetch(`${API}/v3/paths/get/live`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(String(r.status));
    const p = await r.json();
    const now = Date.now();
    const online = !!p.ready;
    ingest = {
      online,
      bitrateKbps: online
        ? bitrateKbps(last.bytes, last.at, p.inboundBytes ?? p.bytesReceived ?? 0, now)
        : 0,
      viewers: viewersFrom(p.readers),
      readers: (p.readers ?? []).length,
      since: online ? (ingest.online ? ingest.since : new Date().toISOString()) : null,
    };
    last = { bytes: p.inboundBytes ?? p.bytesReceived ?? 0, at: now };
  } catch {
    ingest = { online: false, bitrateKbps: 0, viewers: 0, readers: 0, since: null };
    last = { bytes: null, at: 0 };
  }
  if (ingest.online && !wasOnline) void announce();
  wasOnline = ingest.online;
  for (const t of targets) manage(t);
}

async function announce() {
  const hook = env.DISCORD_WEBHOOK_URL;
  if (!hook) return;
  await fetch(hook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      content: `🟢 VITAEGIS LIVE is on air: ${env.SITE_URL ?? 'https://www.vitaegis.com'}/live`,
    }),
  }).catch(() => undefined);
}

function manage(t) {
  const s = state.get(t.name);
  if (!t.enabled || s.proc) return;
  if (!ingest.online) {
    s.state = 'waiting';
    return;
  }
  if (s.retryAt && Date.now() < s.retryAt) return;
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-rtsp_transport',
    'tcp',
    '-i',
    SRC,
    '-c',
    'copy',
    '-f',
    'flv',
    t.output,
  ];
  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  s.proc = proc;
  s.since = new Date().toISOString();
  s.state = 'live';
  proc.stderr.on('data', (d) => {
    s.lastError = mask(String(d).trim().split('\n').pop() ?? '', targets).slice(0, 200);
  });
  proc.on('error', (e) => {
    s.lastError = String(e.message).slice(0, 200);
  });
  proc.on('close', (code) => {
    const uptime = Date.now() - Date.parse(s.since);
    s.proc = null;
    s.restarts += 1;
    s.backoff = uptime > 60_000 ? 5000 : Math.min(s.backoff * 2, 60_000);
    s.retryAt = Date.now() + s.backoff;
    s.state = ingest.online ? 'error' : 'waiting';
    if (code !== 0 && !s.lastError) s.lastError = `ffmpeg exited ${code}`;
  });
}

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

createServer(async (req, res) => {
  if (req.url === '/healthz') return json(res, 200, { ok: true });
  if (req.url === '/auth' && req.method === 'POST') {
    let raw = '';
    for await (const c of req) raw += c;
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {}
    return authDecision(body, INGEST_KEY) ? json(res, 200, {}) : json(res, 401, {});
  }
  if (req.url === '/status') {
    if (!STATUS_TOKEN || req.headers.authorization !== `Bearer ${STATUS_TOKEN}`)
      return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, {
      ingest,
      relays: [...state.values()].map(({ proc, backoff, retryAt, ...rest }) => rest),
      updatedAt: new Date().toISOString(),
    });
  }
  json(res, 404, { error: 'not found' });
}).listen(8088);

if (!INGEST_KEY) console.error('INGEST_KEY is empty: nobody can publish until you set it.');
setInterval(poll, 3000);
void poll();
