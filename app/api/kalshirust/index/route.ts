import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const BRTI_URL = 'https://kalshi-public-docs.s3.amazonaws.com/external/crypto/btc_history.json';

/** One S3 read serves every open tab for this long. */
const TTL_MS = 500;

type Answer = { status: number; body: unknown };
let cached: { at: number; answer: Answer } | null = null;
let pending: Promise<Answer> | null = null;

/** Kalshi's own BTC index feed: the last 60 one-second prints and the 60-second average that
 *  settles each window. It is the line Kalshi's chart draws. */
export async function GET() {
  if (!cached || Date.now() - cached.at >= TTL_MS) {
    pending ??= read()
      .then((answer) => {
        cached = answer.status === 200 ? { at: Date.now(), answer } : null;
        return answer;
      })
      .finally(() => {
        pending = null;
      });
  }
  const { status, body } = pending ? await pending : cached!.answer;
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function read(): Promise<Answer> {
  try {
    const res = await fetch(`${BRTI_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return { status: 502, body: { error: `Kalshi ${res.status}` } };
    const v = (await res.json()) as {
      timeseries_adjusted?: unknown;
      timeseries?: unknown;
      maturity_ts_ms?: unknown;
    };
    const nums = (a: unknown) =>
      Array.isArray(a) ? a.filter((x): x is number => typeof x === 'number') : [];
    const prints = nums(v.timeseries_adjusted);
    const avg = nums(v.timeseries);
    const asOf = Number(v.maturity_ts_ms);
    if (!prints.length || !Number.isFinite(asOf)) {
      return { status: 502, body: { error: 'unexpected feed shape' } };
    }
    return { status: 200, body: { asOf, prints, avg: avg[avg.length - 1] ?? null } };
  } catch (e) {
    return {
      status: 502,
      body: { error: e instanceof Error ? e.message : 'Kalshi did not answer' },
    };
  }
}
