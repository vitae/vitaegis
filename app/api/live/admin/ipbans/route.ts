import { NextRequest, NextResponse } from 'next/server';
import { actorFor, db, fail, noStore, notConfigured } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

/** Owner only: current IP bans, as short hash prefixes (the raw address is never stored). */
export async function GET(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const actor = await actorFor(req, admin);
  if (!actor.owner) return fail('Owner only', 403);
  const { data } = await admin
    .from('live_ip_bans')
    .select('ip_hash, until, reason, created_at')
    .order('created_at', { ascending: false })
    .limit(100);
  const now = Date.now();
  const bans = (data ?? [])
    .filter((b) => b.until === null || Date.parse(b.until) > now)
    .map((b) => ({
      id: b.ip_hash.slice(0, 12),
      until: b.until,
      reason: b.reason,
      createdAt: b.created_at,
    }));
  return NextResponse.json({ enabled: !!process.env.LIVE_IP_SALT, bans }, { headers: noStore });
}
