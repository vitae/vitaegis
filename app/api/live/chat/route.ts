import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import {
  BURST_LIMIT,
  BURST_WINDOW_S,
  autoBanStrikes,
  clientIp,
  hasFoulLanguage,
  banActive,
  NAME_RE,
  cleanBody,
  slowModeVerdict,
} from '@/lib/live/core';
import { actorFor, db, fail, guestKey, ipHashOf, noStore, notConfigured } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

const RESERVED_NAME =
  /^(owner|admin|mod|moderator|bot|vitae|vitaegis|support|staff|system|everyone)/i;

const COLS = 'id, display_name, badge, body, reply_to, deleted, created_at';

/** Public: the latest messages, or everything after `after` (the AI bot and a reconnecting client use that). */
export async function GET(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const after = Number(req.nextUrl.searchParams.get('after') ?? 0);
  const limit = Math.min(Math.max(Number(req.nextUrl.searchParams.get('limit') ?? 60), 1), 100);
  const q = admin.from('live_messages').select(COLS);
  const { data, error } =
    Number.isFinite(after) && after > 0
      ? await q.gt('id', after).order('id', { ascending: true }).limit(limit)
      : await q.order('id', { ascending: false }).limit(limit);
  if (error) return fail('Could not load chat', 500);
  const rows = after > 0 ? data : [...(data ?? [])].reverse();
  const { data: s } = await admin
    .from('live_settings')
    .select('slow_mode_s, bot_paused, bot_clear_at')
    .eq('id', 1)
    .maybeSingle();
  return NextResponse.json({ messages: rows ?? [], settings: s }, { headers: noStore });
}

/** Signed-in users send a message. Every limit is enforced here, never in the browser. */
export async function POST(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const actor = await actorFor(req, admin);
  const input = (await req.json().catch(() => null)) as {
    body?: unknown;
    replyTo?: unknown;
    guest?: unknown;
  } | null;
  const guest = !actor.userId || !actor.profile;
  let name = actor.profile?.display_name ?? '';
  if (guest) {
    name = typeof input?.guest === 'string' ? input.guest.trim() : '';
    if (!NAME_RE.test(name) || RESERVED_NAME.test(name))
      return fail('Pick a name: 3 to 20 letters, numbers or _', 409, { needName: true });
  }
  const body = cleanBody(input?.body);
  if (!body) return fail('Say something');
  const replyTo = Number.isInteger(input?.replyTo) ? (input!.replyTo as number) : null;

  const now = Date.now();
  const ip = clientIp(req.headers);
  const ipHash = guest ? guestKey(ip) : ipHashOf(ip);
  if (guest && !ipHash) return fail('Could not identify this connection', 400);
  if (ipHash && !actor.owner) {
    const { data: ipBan } = await admin
      .from('live_ip_bans')
      .select('until')
      .eq('ip_hash', ipHash)
      .maybeSingle();
    if (ipBan && banActive(ipBan.until, now))
      return fail('This connection is banned from chat', 403);
  }
  if (!actor.mod && hasFoulLanguage(body)) {
    const limit = autoBanStrikes();
    if (ipHash && limit > 0) {
      const { data: st } = await admin
        .from('live_ip_strikes')
        .select('strikes')
        .eq('ip_hash', ipHash)
        .maybeSingle();
      const strikes = (st?.strikes ?? 0) + 1;
      await admin
        .from('live_ip_strikes')
        .upsert({ ip_hash: ipHash, strikes, last_at: new Date().toISOString() });
      if (strikes >= limit) {
        await admin.from('live_ip_bans').upsert({
          ip_hash: ipHash,
          until: new Date(now + 24 * 3600_000).toISOString(),
          reason: `auto: ${strikes} foul-language strikes`,
        });
      }
    }
    return fail('That language is not allowed in this chat', 422);
  }
  const { data: ban } = guest
    ? { data: null }
    : await admin.from('live_bans').select('until').eq('user_id', actor.userId!).maybeSingle();
  if (ban && banActive(ban.until, now)) {
    return fail(ban.until ? 'You are timed out' : 'You are banned from chat', 403);
  }

  if (!actor.mod) {
    const since = new Date(now - BURST_WINDOW_S * 1000).toISOString();
    const sel = admin.from('live_messages').select('id', { count: 'exact', head: true });
    const { count } = await (
      guest ? sel.eq('ip_hash', ipHash!).is('user_id', null) : sel.eq('user_id', actor.userId!)
    ).gte('created_at', since);
    if ((count ?? 0) >= BURST_LIMIT) return fail('Slow down', 429);
  }

  const { data: s } = await admin
    .from('live_settings')
    .select('slow_mode_s')
    .eq('id', 1)
    .maybeSingle();
  const lastSel = admin.from('live_messages').select('created_at');
  const { data: last } = await (
    guest
      ? lastSel.eq('ip_hash', ipHash!).is('user_id', null)
      : lastSel.eq('user_id', actor.userId!)
  )
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  const verdict = slowModeVerdict(
    s?.slow_mode_s ?? 0,
    last ? Date.parse(last.created_at) : null,
    now,
    actor.mod,
  );
  if (!verdict.ok) return fail(`Slow mode: wait ${verdict.waitS}s`, 429, { waitS: verdict.waitS });

  const { data, error } = await admin
    .from('live_messages')
    .insert({
      user_id: guest ? null : actor.userId,
      display_name: name,
      badge: guest ? null : actor.badge,
      body,
      reply_to: replyTo,
      ip_hash: ipHash,
    })
    .select(COLS)
    .single();
  if (error) return fail('Could not send', 500);
  if (ipHash && !guest) {
    void admin.from('live_profiles').update({ last_ip_hash: ipHash }).eq('user_id', actor.userId);
  }
  return NextResponse.json({ ok: true, message: data }, { headers: noStore });
}
