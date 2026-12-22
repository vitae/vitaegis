import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import {
  BURST_LIMIT,
  BURST_WINDOW_S,
  banActive,
  cleanBody,
  slowModeVerdict,
} from '@/lib/live/core';
import { actorFor, db, fail, noStore, notConfigured } from '@/lib/live/server';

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

  const { data, error } = await admin
    .from('live_messages')
    .insert({
      user_id: actor.userId,
      display_name: actor.profile.display_name,
      badge: actor.badge,
      body,
      reply_to: replyTo,
    })
    .select(COLS)
    .single();
  if (error) return fail('Could not send', 500);
  return NextResponse.json({ ok: true, message: data }, { headers: noStore });
}
