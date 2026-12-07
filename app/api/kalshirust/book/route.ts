import { NextRequest, NextResponse } from 'next/server';
import { WINDOW_TICKER } from '@/lib/kalshirust';

export const dynamic = 'force-dynamic';

const KALSHI_HOST = process.env.KALSHI_PUBLIC_HOST ?? 'https://api.elections.kalshi.com';

interface KalshiBookRow {
  yes_ask_dollars?: string;
  yes_bid_dollars?: string;
  no_ask_dollars?: string;
  no_bid_dollars?: string;
  status?: string;
}

/** A side's price in cents; 0c and 100c mean no one is quoting it, so they read as no price. */
const cents = (d: string | undefined) => {
  if (d == null || d === '') return null;
  const c = Math.round(Number(d) * 100);
  return c > 0 && c < 100 ? c : null;
};

/** Kalshi's book for one BTC window, read fresh on every call: what the buy buttons on /kalshirust
 *  poll each second. Public. */
export async function GET(req: NextRequest) {
  const ticker = req.nextUrl.searchParams.get('ticker') ?? '';
  if (!WINDOW_TICKER.test(ticker)) {
    return NextResponse.json({ error: 'ticker is not a Kalshi market' }, { status: 400 });
  }
  try {
    const res = await fetch(`${KALSHI_HOST}/trade-api/v2/markets/${encodeURIComponent(ticker)}`, {
      cache: 'no-store',
    });
    if (!res.ok) return NextResponse.json({ error: `Kalshi ${res.status}` }, { status: 502 });
    const { market: m } = (await res.json()) as { market?: KalshiBookRow };
    if (!m) return NextResponse.json({ error: 'no such market' }, { status: 404 });
    return NextResponse.json(
      {
        ticker,
        yesAsk: cents(m.yes_ask_dollars),
        yesBid: cents(m.yes_bid_dollars),
        noAsk: cents(m.no_ask_dollars),
        noBid: cents(m.no_bid_dollars),
        status: m.status ?? null,
        at: Date.now(),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Kalshi did not answer' },
      { status: 502 },
    );
  }
}
