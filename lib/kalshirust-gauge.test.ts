import { describe, expect, it } from 'vitest';
import {
  gaugeRecord,
  needleAngle,
  scoreWindows,
  volVsAverage,
  type WindowScoreRow,
} from './kalshirust-gauge';

const row = (
  minute: number,
  strike: number,
  over: Partial<WindowScoreRow> = {},
): WindowScoreRow => ({
  close_time: new Date(Date.UTC(2026, 11, 24, 18, minute)).toISOString(),
  ticker: `T${minute}`,
  strike,
  side: 'yes',
  sigma_peak: 1.2,
  secs_left: 600,
  gate: 1,
  zone: 'trade',
  win_chance: 0.85,
  mult: 5.7,
  vol_ratio: 0.6,
  vol_state: 'calm',
  vol_1h_usd: 20,
  crosses: 0,
  streak: 2,
  streak_zone: true,
  ...over,
});

describe('scoreWindows', () => {
  it('reads each result from the next window strike and tallies bets by account', () => {
    const rows = [row(0, 100), row(15, 110, { side: 'no' }), row(30, 120), row(60, 90)];
    const out = scoreWindows(rows, [
      { ticker: 'T0', account: 'paper', won: true },
      { ticker: 'T0', account: 'live', won: false },
      { ticker: 'T0', account: 'paper', won: true },
    ]);
    expect(out.map((w) => w.leaderWon)).toEqual([true, false, null, null]);
    expect(out[0].paper).toEqual({ wins: 2, losses: 0 });
    expect(out[0].live).toEqual({ wins: 0, losses: 1 });
    expect(out[1].paper).toEqual({ wins: 0, losses: 0 });
  });
});

describe('volVsAverage', () => {
  it('needs 8 windows and divides by their average', () => {
    const rows = Array.from({ length: 8 }, (_, i) => row(i * 15, 100, { vol_1h_usd: 20 }));
    expect(volVsAverage(30, rows)).toBeCloseTo(1.5);
    expect(volVsAverage(30, rows.slice(1))).toBeNull();
    expect(volVsAverage(null, rows)).toBeNull();
  });
});

describe('gaugeRecord', () => {
  it('groups windows by label', () => {
    const scored = scoreWindows(
      [
        row(0, 100),
        row(15, 110, { vol_state: 'choppy', streak_zone: false, zone: 'skip' }),
        row(30, 105),
      ],
      [{ ticker: 'T0', account: 'paper', won: true }],
    );
    const rec = gaugeRecord(scored);
    const zone = rec.find((r) => r.label === 'Win-streak zone');
    expect(zone).toMatchObject({
      windows: 2,
      leaderWins: 1,
      leaderSettled: 1,
      bets: { wins: 1, losses: 0 },
    });
    expect(rec.find((r) => r.label === 'Choppy')).toMatchObject({
      windows: 1,
      leaderWins: 0,
      leaderSettled: 1,
    });
  });
});

describe('needleAngle', () => {
  it('maps 50% to 100% onto a half circle', () => {
    expect(needleAngle(0.5)).toBe(-90);
    expect(needleAngle(0.75)).toBe(0);
    expect(needleAngle(1)).toBe(90);
    expect(needleAngle(0.2)).toBe(-90);
  });
});
