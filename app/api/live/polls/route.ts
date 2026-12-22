import { NextRequest } from 'next/server';
import { actorFor, db, fail, notConfigured, ok } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

interface NewPoll {
  action?: 'create' | 'close';
  question?: string;
  options?: Array<{ label?: string; emoji?: string }>;
  freeVotes?: number;
  pollId?: string;
}

/** Owner only. Creating a poll closes any poll that is still open, so there is one live poll at a time. */
export async function POST(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const actor = await actorFor(req, admin);
  if (!actor.owner) return fail('Owner only', 403);
  const b = (await req.json().catch(() => null)) as NewPoll | null;
  if (b?.action === 'close') {
    if (typeof b.pollId !== 'string') return fail('Missing poll');
    await admin
      .from('live_polls')
      .update({ status: 'closed', closed_at: new Date().toISOString() })
      .eq('id', b.pollId);
    return ok();
  }
  const question = (b?.question ?? '').trim().slice(0, 140);
  const options = (b?.options ?? [])
    .map((o) => ({
      label: (o.label ?? '').trim().slice(0, 40),
      emoji: (o.emoji ?? '⚡').trim().slice(0, 16) || '⚡',
    }))
    .filter((o) => o.label)
    .slice(0, 6);
  if (question.length < 3) return fail('Question is too short');
  if (options.length < 2) return fail('Need at least two options');
  const free = Number.isInteger(b?.freeVotes) ? Math.min(Math.max(b!.freeVotes!, 0), 20) : 1;
  await admin
    .from('live_polls')
    .update({ status: 'closed', closed_at: new Date().toISOString() })
    .eq('status', 'open');
  const { data: poll, error } = await admin
    .from('live_polls')
    .insert({ question, free_votes_per_user: free })
    .select('id')
    .single();
  if (error) return fail('Could not create', 500);
  const { error: oe } = await admin
    .from('live_poll_options')
    .insert(
      options.map((o, i) => ({ poll_id: poll.id, label: o.label, emoji: o.emoji, position: i })),
    );
  if (oe) {
    await admin.from('live_polls').delete().eq('id', poll.id);
    return fail('Could not create options', 500);
  }
  return ok({ id: poll.id });
}
