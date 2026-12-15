import { NextResponse } from 'next/server';
import { GAME_SERIES, nflBoard, PROP_SERIES, type KMarket, type NflBoard } from '@/lib/kalshirust-nfl';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const KALSHI = `${process.env.KALSHI_PUBLIC_HOST ?? 'https://api.elections.kalshi.com'}/trade-api/v2/markets`;
const NFLVERSE = 'https://github.com/nflverse/nflverse-data/releases/download';
const BOARD_TTL_MS = 5 * 60_000;
const DATA_TTL_MS = 6 * 3_600_000;

let board: { at: number; body: NflBoard } | null = null;
const files = new Map<string, { at: number; text: string }>();

async function nflverse(path: string): Promise<string> {
  const hit = files.get(path);
  if (hit && Date.now() - hit.at < DATA_TTL_MS) return hit.text;
  const res = await fetch(`${NFLVERSE}/${path}`, { cache: 'no-store' });
  if (!res.ok) {
    if (hit) return hit.text;
    throw new Error(`nflverse ${path} answered ${res.status}`);
  }
  const text = await res.text();
  files.set(path, { at: Date.now(), text });
  return text;
}

async function openMarkets(series: string): Promise<KMarket[]> {
  const out: KMarket[] = [];
  let cursor = '';
  for (let page = 0; page < 10; page++) {
    const res = await fetch(`${KALSHI}?series_ticker=${series}&status=open&limit=1000${cursor ? `&cursor=${cursor}` : ''}`, {
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`Kalshi answered ${res.status} for ${series}`);
    const body = (await res.json()) as { markets?: KMarket[]; cursor?: string };
    out.push(...(body.markets ?? []));
    cursor = body.cursor ?? '';
    if (!cursor) break;
  }
  return out;
}

/** NFL picks for /kalshirust: Kalshi's open NFL legs rated against this season's stats, and combos of the legs
 * that beat their price. Public, read only, cached 5 minutes. Places no orders. */
export async function GET() {
  const headers = { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' };
  if (board && Date.now() - board.at < BOARD_TTL_MS) return NextResponse.json(board.body, { headers });
  try {
    const now = Date.now();
    const d = new Date(now);
    const season = d.getUTCMonth() >= 2 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
    const series = [...Object.keys(PROP_SERIES), ...GAME_SERIES];
    const [scheduleCsv, statsCsv, injuriesCsv, ...lists] = await Promise.all([
      nflverse('schedules/games.csv'),
      nflverse(`stats_player/stats_player_week_${season}.csv`),
      nflverse(`injuries/injuries_${season}.csv`).catch(() => ''),
      ...series.map(openMarkets),
    ]);
    const markets = Object.fromEntries(series.map((s, i) => [s, lists[i]]));
    const body = nflBoard({ season, markets, scheduleCsv, statsCsv, injuriesCsv, now });
    board = { at: now, body };
    return NextResponse.json(body, { headers });
  } catch (e) {
    if (board) return NextResponse.json(board.body, { headers });
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not build the NFL picks' }, { status: 502 });
  }
}
