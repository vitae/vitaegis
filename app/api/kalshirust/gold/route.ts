import { NextResponse } from 'next/server';
import { goldBoard } from '@/lib/kalshirust-gold';

export const dynamic = 'force-dynamic';

const MARKETS = 'https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=KXGOLD15M';
/** Closed windows shown: six hours of 15-minute windows. */
const CLOSED = 24;

async function markets(query: string): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${MARKETS}&${query}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Kalshi answered ${res.status}`);
  const body = (await res.json()) as { markets?: Record<string, unknown>[] };
  return body.markets ?? [];
}

/** Kalshi's 15-minute gold market for the paper panel on /kalshirust: the open window and the last closed ones. Public. */
export async function GET() {
  try {
    const [open, settled] = await Promise.all([
      markets('status=open&limit=1'),
      markets(`status=settled&limit=${CLOSED}`),
    ]);
    return NextResponse.json(
      { ...goldBoard(open[0] ?? null, settled), generatedAt: new Date().toISOString() },
      { headers: { 'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=30' } },
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Could not read the gold market' },
      { status: 502 },
    );
  }
}
