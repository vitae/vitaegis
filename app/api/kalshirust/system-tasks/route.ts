import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { secretsMatch } from '@/lib/admin-auth';
import { cleanSystemTasks } from '@/lib/kalshirust-system-tasks';

export const dynamic = 'force-dynamic';

function keyAllowed(sent: string | null) {
  const hash = process.env.SYSTEM_TASKS_KEY_SHA256;
  if (hash && sent && secretsMatch(createHash('sha256').update(sent).digest('hex'), hash.trim().toLowerCase())) return true;
  return secretsMatch(sent, process.env.SYSTEM_TASKS_KEY);
}

/** Hermes's daily report posts the profit tasks per system-map node here (x-system-tasks-key). Text only: nothing here reaches the bot. */
export async function POST(req: NextRequest) {
  if (!keyAllowed(req.headers.get('x-system-tasks-key'))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const body = (await req.json().catch(() => null)) as { tasks?: unknown; source?: unknown } | null;
  const tasks = cleanSystemTasks(body?.tasks);
  if (!Object.keys(tasks).length) return NextResponse.json({ error: 'no valid tasks' }, { status: 400 });
  const source = typeof body?.source === 'string' ? body.source.slice(0, 120) : 'hermes';
  const { error } = await db
    .from('kalshirust_system_tasks')
    .upsert({ id: 1, tasks, source, updated_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, nodes: Object.keys(tasks) });
}
