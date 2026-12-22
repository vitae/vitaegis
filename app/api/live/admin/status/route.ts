import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { actorFor, db, fail, noStore, notConfigured } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

/** Owner only: ingest and relay health from the stream server's status service (see services/stream-server). */
export async function GET(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const actor = await actorFor(req, admin);
  if (!actor.owner) return fail('Owner only', 403);
  const url = process.env.STREAM_STATUS_URL;
  if (!url) return NextResponse.json({ configured: false }, { headers: noStore });
  try {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${process.env.STREAM_STATUS_TOKEN ?? ''}` },
      signal: AbortSignal.timeout(4000),
      cache: 'no-store',
    });
    if (!res.ok)
      return NextResponse.json(
        { configured: true, reachable: false, httpStatus: res.status },
        { headers: noStore },
      );
    return NextResponse.json(
      { configured: true, reachable: true, ...(await res.json()) },
      { headers: noStore },
    );
  } catch {
    return NextResponse.json({ configured: true, reachable: false }, { headers: noStore });
  }
}
