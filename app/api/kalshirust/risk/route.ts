import { NextResponse } from 'next/server';
import { RISK_ORDER_PREFIX, riskRuleBets, type RiskSettle } from '@/lib/kalshirust-risk';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const TTL_MS = 15_000;
const STAKE_CENTS = 10_000;
let cache: { at: number; body: unknown } | null = null;

interface ExtraRow {
  close_time: string;
  ticker: string;
  side: 'yes' | 'no';
  secs_left: number;
  sigma_peak: number;
  price: number | null;
  yes_won: boolean | null;
}

/** The paper bets that RISK mode would have added: Forecast needs 0.9 sigmas ahead instead of 1.0, so a window whose leader peaked
 *  between 0.9 and 1.0 inside Forecast's buying time is a bet SAFE skipped. Priced from the book at that second, $100 a bet.
 *  Analog and Dip Rule bet on this account only; the bot records those itself. */
export async function GET() {
  const headers = { 'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=60' };
  if (cache && Date.now() - cache.at < TTL_MS) return NextResponse.json(cache.body, { headers });
  const db = supabaseAdmin();
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  const { data: cfg } = await db
    .from('kalshirust_config')
    .select('shown_since')
    .eq('id', 1)
    .maybeSingle();
  const since = cfg?.shown_since ?? new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [{ data, error: extrasError }, own] = await Promise.all([
    db.rpc('kalshirust_risk_extras', { p_since: since }),
    db
      .from('kalshirust_events')
      .select(
        'client_order_id, ticker, close_time, side, seconds_to_close, price_cents, count, cost_cents, fee_cents, pnl_cents',
      )
      .eq('kind', 'settle')
      .eq('source', 'shadow')
      .like('client_order_id', `${RISK_ORDER_PREFIX}%`)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1000),
  ]);
  const error = extrasError ?? own.error;
  if (error) {
    if (cache) return NextResponse.json(cache.body, { headers });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  const projected = ((data ?? []) as ExtraRow[]).flatMap((r) => {
    const cents = r.price == null ? NaN : Math.round(r.price * 100);
    if (!(cents >= 5 && cents <= 97) || r.yes_won == null) return [];
    const count = Math.floor(STAKE_CENTS / cents);
    if (count < 1) return [];
    const cost = count * cents;
    const p = cents / 100;
    const fee = Math.ceil(0.07 * count * p * (1 - p) * 100);
    const won = r.side === 'yes' ? r.yes_won : !r.yes_won;
    return [
      {
        rule: 'forecast',
        ticker: r.ticker,
        closeTime: r.close_time,
        side: r.side,
        sigma: r.sigma_peak,
        secsLeft: r.secs_left,
        priceCents: cents,
        count,
        costCents: cost + fee,
        won,
        pnlCents: won ? count * 100 - cost - fee : -(cost + fee),
      },
    ];
  });
  const bets = [...projected, ...riskRuleBets((own.data ?? []) as RiskSettle[])];
  const body = { asOf: new Date().toISOString(), since, bets };
  cache = { at: Date.now(), body };
  return NextResponse.json(body, { headers });
}
