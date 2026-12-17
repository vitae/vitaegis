import { NextResponse } from 'next/server';
import type { NflBoard } from '@/lib/kalshirust-nfl';
import { liveBoard } from '@/lib/kalshirust-nfl-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const BOARD_TTL_MS = 5 * 60_000;
let board: { at: number; body: NflBoard } | null = null;

/** NFL picks for /kalshirust: Kalshi's open NFL legs rated against this season's stats, and combos of the legs
 * that beat their price. Public, read only, cached 5 minutes. Places no orders. */
export async function GET() {
  const headers = { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' };
  if (board && Date.now() - board.at < BOARD_TTL_MS)
    return NextResponse.json(board.body, { headers });
  try {
    const now = Date.now();
    const body: NflBoard = { ...(await liveBoard(now)), allLegs: undefined };
    board = { at: now, body };
    return NextResponse.json(body, { headers });
  } catch (e) {
    if (board) return NextResponse.json(board.body, { headers });
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Could not build the NFL picks' },
      { status: 502 },
    );
  }
}
