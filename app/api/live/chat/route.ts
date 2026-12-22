import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import {
  BURST_LIMIT,
  BURST_WINDOW_S,
  autoBanStrikes,
  clientIp,
  hasFoulLanguage,
  banActive,
  cleanBody,
  slowModeVerdict,
} from '@/lib/live/core';
import { isMember } from '@/lib/live/members';
import { actorFor, db, fail, ipHashOf, noStore, notConfigured } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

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
  if (!actor.userId) return fail('Sign in to chat', 401);
  if (!actor.profile) return fail('Pick a display name first', 409, { needProfile: true });

  const input = (await req.json().catch(() => null)) as {
    body?: unknown;
    replyTo?: unknown;
  } | null;
  const body = cleanBody(input?.body);
  if (!body) return fail('Say something');
  const replyTo = Number.isInteger(input?.replyTo) ? (input!.replyTo as number) : null;

  const now = Date.now();
  const ipHash = ipHashOf(clientIp(req.headers));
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
  const { data: ban } = await admin
    .from('live_bans')
    .select('until')
    .eq('user_id', actor.userId)
    .maybeSingle();
  if (ban && banActive(ban.until, now)) {
    return fail(ban.until ? 'You are timed out' : 'You are banned from chat', 403);
  }

  if (!actor.mod) {
    const since = new Date(now - BURST_WINDOW_S * 1000).toISOString();
    const { count } = await admin
      .from('live_messages')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', actor.userId)
      .gte('created_at', since);
    if ((count ?? 0) >= BURST_LIMIT) return fail('Slow down', 429);
  }

  const { data: s } = await admin
    .from('live_settings')
    .select('slow_mode_s')
    .eq('id', 1)
    .maybeSingle();
  const { data: last } = await admin
    .from('live_messages')
    .select('created_at')
    .eq('user_id', actor.userId)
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

  const free = actor.owner || actor.mod || (await isMember(admin, actor.userId));
  if (!free) {
    const { data: spent } = await admin.rpc('live_spend_message', { p_user: actor.userId });
    if (!spent) return fail('Messages cost $5 each. Buy one to chat.', 402, { needPayment: true });
  }
  const { data, error } = await admin
    .from('live_messages')
    .insert({
      user_id: actor.userId,
      display_name: actor.profile.display_name,
      badge: actor.badge,
      body,
      reply_to: replyTo,
      ip_hash: ipHash,
    })
    .select(COLS)
    .single();
  if (error) {
    if (!free) await admin.rpc('live_refund_message', { p_user: actor.userId });
    return fail('Could not send', 500);
  }
  if (ipHash) {
    void admin.from('live_profiles').update({ last_ip_hash: ipHash }).eq('user_id', actor.userId);
  }
  return NextResponse.json({ ok: true, message: data }, { headers: noStore });
}
