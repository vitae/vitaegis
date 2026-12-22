import { NextRequest } from 'next/server';
import { cleanBody } from '@/lib/live/core';
import { BOT_NAME, botAuthed, db, fail, notConfigured, ok } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

const BOT_MAX = 280;

/** The RTX 3080 worker posts here with LIVE_BOT_TOKEN. Paused means nothing is accepted. */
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
  const input = (await req.json().catch(() => null)) as {
    body?: unknown;
    replyTo?: unknown;
  } | null;
  const body = cleanBody(input?.body).slice(0, BOT_MAX);
  if (!body) return fail('Empty');
  const { data, error } = await admin
    .from('live_messages')
    .insert({
      user_id: null,
      display_name: BOT_NAME,
      badge: 'BOT',
      body,
      reply_to: Number.isInteger(input?.replyTo) ? (input!.replyTo as number) : null,
    })
    .select('id')
    .single();
  if (error) return fail('Could not send', 500);
  return ok({ id: data.id });
}
