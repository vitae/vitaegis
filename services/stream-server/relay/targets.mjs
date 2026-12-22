// Pure helpers for the relay supervisor: which platforms are on, their output URLs, and the
// MediaMTX HTTP-auth decision. No I/O here so it can be unit tested.
import { timingSafeEqual } from 'node:crypto';

export const TARGETS = [
  { name: 'youtube', label: 'YouTube', defaultUrl: 'rtmp://a.rtmp.youtube.com/live2' },
  { name: 'twitch', label: 'Twitch', defaultUrl: 'rtmp://live.twitch.tv/app' },
  {
    name: 'facebook',
    label: 'Facebook Live',
    defaultUrl: 'rtmps://live-api-s.facebook.com:443/rtmp',
  },
  { name: 'kick', label: 'Kick', defaultUrl: null },
  { name: 'instagram', label: 'Instagram Live', defaultUrl: null },
  { name: 'tiktok', label: 'TikTok LIVE', defaultUrl: null },
  { name: 'discord', label: 'Discord (RTMP bridge)', defaultUrl: null, keyOptional: true },
];

/** Resolve every target from env. A target with no key (or no URL where none has a default) is simply off. */
export function resolveTargets(env) {
  return TARGETS.map((t) => {
    const up = t.name.toUpperCase();
    const key = (env[`${up}_STREAM_KEY`] ?? '').trim();
    const url = (env[`${up}_RTMP_URL`] ?? t.defaultUrl ?? '').trim();
    const switchedOff = (env[`${up}_ENABLED`] ?? '').trim().toLowerCase() === 'false';
    let reason = null;
    if (switchedOff) reason = 'disabled';
    else if (!url) reason = `missing ${up}_RTMP_URL`;
    else if (!key && !t.keyOptional) reason = `missing ${up}_STREAM_KEY`;
    const out = url.replace(/\/+$/, '') + (key ? `/${key}` : '');
    return { name: t.name, label: t.label, enabled: reason === null, reason, output: out };
  });
}

export function mask(text, targets) {
  let s = String(text);
  for (const t of targets) {
    const tail = t.output.split('/').pop();
    if (tail && tail.length > 5) s = s.split(tail).join('***');
  }
  return s;
}

function safeEqual(a, b) {
  const x = Buffer.from(a ?? '');
  const y = Buffer.from(b ?? '');
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

const PRIVATE_IP = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fd[0-9a-f]{2}:)/i;

/** MediaMTX authMethod=http body → allow or deny. Publishing needs ?key=INGEST_KEY; viewing path "live" is public. */
export function authDecision(body, ingestKey) {
  const { action, path, query, ip } = body ?? {};
  if (action === 'api' || action === 'metrics' || action === 'pprof')
    return PRIVATE_IP.test(ip ?? '');
  if (path !== 'live') return false;
  if (action === 'publish') {
    const key = new URLSearchParams(query ?? '').get('key');
    return safeEqual(key, ingestKey);
  }
  return action === 'read' || action === 'playback';
}

/** Viewer estimate from MediaMTX's path info: WebRTC sessions count one each; an HLS muxer counts as one. */
export function viewersFrom(readers) {
  return (readers ?? []).filter((r) => !/^rtsps?Session$/.test(r.type ?? '')).length;
}

export function bitrateKbps(prevBytes, prevAt, bytes, at) {
  if (prevBytes == null || at <= prevAt || bytes < prevBytes) return 0;
  return Math.round(((bytes - prevBytes) * 8) / ((at - prevAt) / 1000) / 1000);
}
