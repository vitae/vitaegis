import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { actorFor, db, noStore, notConfigured } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

/** One read for the hub sidebar and the OBS overlay; Realtime then keeps it fresh. */
export async function GET(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const [{ data: poll }, { data: tips }, { data: board }, { data: bot }, { data: settings }] =
    await Promise.all([
      admin
        .from('live_polls')
        .select('id, question, status, free_votes_per_user, created_at')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      admin
        .from('live_tips')
        .select('id, display_name, amount_cents, message, created_at')
        .order('id', { ascending: false })
        .limit(8),
      admin
        .from('live_profiles')
        .select('display_name, supporter_cents')
        .gt('supporter_cents', 0)
        .order('supporter_cents', { ascending: false })
        .limit(5),
      admin
        .from('live_messages')
        .select('id, body, created_at, reply_to')
        .eq('badge', 'BOT')
        .eq('deleted', false)
        .order('id', { ascending: false })
        .limit(3),
      admin.from('live_settings').select('slow_mode_s, bot_paused').eq('id', 1).maybeSingle(),
    ]);

  let options: unknown[] = [];
  let freeUsed = 0;
  if (poll) {
    const { data } = await admin
      .from('live_poll_options')
      .select('id, label, emoji, position, votes')
      .eq('poll_id', poll.id)
      .order('position');
    options = data ?? [];
    if (req.headers.get('authorization') || req.cookies.size) {
      const actor = await actorFor(req, admin);
      if (actor.userId) {
        const { count } = await admin
          .from('live_votes')
          .select('id', { count: 'exact', head: true })
          .eq('poll_id', poll.id)
          .eq('user_id', actor.userId)
          .eq('source', 'free');
        freeUsed = count ?? 0;
      }
    }
  }
  return NextResponse.json(
    {
      poll: poll ? { ...poll, options, freeUsed } : null,
      tips: tips ?? [],
      leaderboard: board ?? [],
      bot: bot ?? [],
      settings,
    },
    { headers: noStore },
  );
}
