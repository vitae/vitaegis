import { NextRequest, NextResponse } from 'next/server';
import { cronAuthed } from '@/lib/admin-auth';
import { db } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

/** Daily: drop chat older than 3 days so the table stays small. */
export async function GET(req: NextRequest) {
  if (!cronAuthed(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const admin = db();
  if (!admin) return NextResponse.json({ skipped: true });
  const { data, error } = await admin.rpc('live_purge_old');
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ purged: data });
}
