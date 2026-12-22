import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { NAME_RE } from '@/lib/live/core';
import { isMember } from '@/lib/live/members';
import { actorFor, db, fail, noStore, notConfigured, stripeTestMode } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

/** Who am I: profile, role, vote credits, and whether tips are on (and in test mode). */
export async function GET(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const actor = await actorFor(req, admin);
  let credits = 0;
  if (actor.userId) {
    const { data } = await admin
      .from('live_wallets')
      .select('vote_credits')
      .eq('user_id', actor.userId)
      .maybeSingle();
    credits = data?.vote_credits ?? 0;
  }
  let msgCredits = 0;
  if (actor.userId) {
    const { data: mc } = await admin
      .from('live_msg_credits')
      .select('credits')
      .eq('user_id', actor.userId)
      .maybeSingle();
    msgCredits = mc?.credits ?? 0;
  }
  const member = actor.owner || actor.mod || (await isMember(admin, actor.userId));
  return NextResponse.json(
    {
      member,
      msgCredits,
      signedIn: !!actor.userId,
      email: actor.email,
      profile: actor.profile,
      badge: actor.badge,
      owner: actor.owner,
      mod: actor.mod,
      credits,
      tips: { enabled: !!process.env.STRIPE_SECRET_KEY, testMode: stripeTestMode() },
    },
    { headers: noStore },
  );
}

/** Create the chat profile once. Names are unique, case-insensitive, letters/digits/underscore. */
export async function POST(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const actor = await actorFor(req, admin);
  if (!actor.userId) return fail('Sign in first', 401);
  if (actor.profile) return fail('You already have a name', 409);
  const input = (await req.json().catch(() => null)) as { displayName?: unknown } | null;
  const name = typeof input?.displayName === 'string' ? input.displayName.trim() : '';
  if (!NAME_RE.test(name)) return fail('3 to 20 letters, digits or underscores');
  if (name.toLowerCase().includes('bot') && !actor.owner) return fail('That name is reserved');
  const { error } = await admin
    .from('live_profiles')
    .insert({ user_id: actor.userId, display_name: name });
  if (error)
    return fail(
      error.code === '23505' ? 'That name is taken' : 'Could not save',
      error.code === '23505' ? 409 : 500,
    );
  return NextResponse.json({ ok: true }, { headers: noStore });
}
