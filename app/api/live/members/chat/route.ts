import { NextRequest, NextResponse } from 'next/server';
import { cleanBody, hasFoulLanguage } from '@/lib/live/core';
import { isMember } from '@/lib/live/members';
import { actorFor, db, fail, noStore, notConfigured } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

const COLS = 'id, display_name, badge, body, created_at';

async function gate(req: NextRequest) {
  const admin = db();
  if (!admin) return { error: notConfigured() };
  const actor = await actorFor(req, admin);
  if (!actor.userId || !actor.profile)
    return { error: fail('Sign in to use the members chat', 401) };
  const ok = actor.owner || actor.mod || (await isMember(admin, actor.userId));
  if (!ok) return { error: fail('Members only', 403) };
  return { admin, actor };
}

/** Members, mods and the owner: the latest members-only messages, or everything after `after`. */
export async function GET(req: NextRequest) {
  const g = await gate(req);
  if (g.error) return g.error;
  const after = Number(req.nextUrl.searchParams.get('after') ?? 0);
  const q = g.admin.from('live_member_messages').select(COLS);
  const { data, error } =
    Number.isFinite(after) && after > 0
      ? await q.gt('id', after).order('id', { ascending: true }).limit(100)
      : await q.order('id', { ascending: false }).limit(60);
  if (error) return fail('Could not load members chat', 500);
  const rows = after > 0 ? data : [...(data ?? [])].reverse();
  return NextResponse.json({ messages: rows ?? [] }, { headers: noStore });
}

export async function POST(req: NextRequest) {
  const g = await gate(req);
  if (g.error) return g.error;
  const { admin, actor } = g;
  const input = (await req.json().catch(() => null)) as { body?: unknown } | null;
  const body = cleanBody(input?.body);
  if (!body) return fail('Say something');
  if (hasFoulLanguage(body) && !actor.owner) return fail('Keep it clean', 422);
  const since = new Date(Date.now() - 2000).toISOString();
  const { count } = await admin
    .from('live_member_messages')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', actor.userId!)
    .gte('created_at', since);
  if ((count ?? 0) > 0) return fail('Slow down', 429);
  const { data, error } = await admin
    .from('live_member_messages')
    .insert({
      user_id: actor.userId,
      display_name: actor.profile!.display_name,
      badge: actor.badge,
      body,
    })
    .select(COLS)
    .single();
  if (error) return fail('Could not send', 500);
  return NextResponse.json({ message: data }, { headers: noStore });
}
