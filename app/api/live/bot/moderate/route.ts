import { NextRequest } from 'next/server';
import { botAuthed, db, fail, notConfigured, ok } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

/** The bot acting as chat moderator: it may remove one message (never ban or time out). Bot messages and mods' messages are left alone. */
export async function POST(req: NextRequest) {
  if (!botAuthed(req)) return fail('Unauthorized', 401);
  const admin = db();
  if (!admin) return notConfigured();
  const { data: s } = await admin
    .from('live_settings')
    .select('bot_paused')
    .eq('id', 1)
    .maybeSingle();
  if (s?.bot_paused) return fail('Bot is paused', 423);
  const b = (await req.json().catch(() => null)) as { id?: unknown } | null;
  if (!Number.isInteger(b?.id)) return fail('Missing id');
  const { data: msg } = await admin
    .from('live_messages')
    .select('user_id, badge')
    .eq('id', b!.id as number)
    .maybeSingle();
  if (!msg) return fail('No such message', 404);
  if (msg.badge === 'BOT' || msg.badge === 'MOD' || msg.badge === 'OWNER')
    return fail('Not removable by the bot', 403);
  await admin
    .from('live_messages')
    .update({ deleted: true, body: '[removed]' })
    .eq('id', b!.id as number);
  return ok();
}
