import { NextRequest } from 'next/server';
import { actorFor, db, fail, notConfigured, ok } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

const MESSAGES: Record<string, [string, number]> = {
  closed: ['That poll is closed', 409],
  bad_option: ['Unknown option', 400],
  bad_power: ['Bad vote power', 400],
  no_free_votes: ['No free votes left on this poll. Tips add vote power.', 409],
  no_credits: ['Not enough vote power. Tips add more.', 402],
};

/** power 0 = a free vote; power 1+ spends vote credits that tips earned. All counting is in Postgres. */
export async function POST(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const actor = await actorFor(req, admin);
  if (!actor.userId || !actor.profile) return fail('Sign in and pick a name to vote', 401);
  const b = (await req.json().catch(() => null)) as {
    pollId?: unknown;
    optionId?: unknown;
    power?: unknown;
  } | null;
  const power = Number.isInteger(b?.power) ? (b!.power as number) : 0;
  if (typeof b?.pollId !== 'string' || typeof b?.optionId !== 'string')
    return fail('Missing poll or option');
  const { data, error } = await admin.rpc('live_cast_vote', {
    p_user: actor.userId,
    p_poll: b.pollId,
    p_option: b.optionId,
    p_power: power,
  });
  if (error) return fail('Could not vote', 500);
  if (data !== 'ok') {
    const [msg, status] = MESSAGES[String(data)] ?? ['Could not vote', 400];
    return fail(msg, status);
  }
  return ok();
}
