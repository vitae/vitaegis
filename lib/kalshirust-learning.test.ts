import { describe, expect, it } from 'vitest';
import type { KalshirustEvent } from './kalshirust';
import { learningLog } from './kalshirust-learning';

let seq = 0;
const learn = (minute: number, title: string, subtitle: string, message: string): KalshirustEvent =>
  ({
    id: `l${seq++}`,
    created_at: new Date(Date.parse('2026-12-08T09:00:00Z') + minute * 60_000).toISOString(),
    kind: 'learn',
    source: 'bot',
    title,
    subtitle,
    message,
  }) as KalshirustEvent;

const SCORES = JSON.stringify([
  {
    rule: 'pullback',
    kind: 'live',
    entries: 19,
    windows: 4,
    win_rate: 1,
    avg_price: 0.7389,
    pnl: 45.12,
    window_net_lower: 5.87,
    proven: false,
  },
  {
    rule: 'chart',
    kind: 'paper',
    entries: 13,
    windows: 12,
    win_rate: 0.5385,
    avg_price: 0.6477,
    pnl: -12,
    window_net_lower: null,
    proven: false,
  },
]);

it('shows the latest run of Hermes findings and its pullback tune', () => {
  const log = learningLog([
    learn(600, 'finding', 'Old finding', 'from the run before'),
    learn(1320, 'finding', 'Leads hold after 20:00 UTC', '61 windows | 93% won'),
    learn(1320, 'finding', 'Thin books lose', '40 windows'),
    learn(
      1320,
      'pullback',
      'Hermes set the live pullback: BTC 0.35% past the strike',
      'quiet tape | replay: 91% won',
    ),
  ]);
  expect(log.findings.map((f) => f.headline).sort()).toEqual([
    'Leads hold after 20:00 UTC',
    'Thin books lose',
  ]);
  expect(log.findings.find((f) => f.headline.startsWith('Leads'))?.evidence).toBe(
    '61 windows; 93% won',
  );
  expect(log.pullbackTune?.evidence).toBe('quiet tape; replay: 91% won');
  expect(log.tune).toBeNull();
});

describe('learningLog', () => {
  const log = learningLog([
    learn(0, 'rules', 'Rules in force', 'Stake flat | Every position holds to the close'),
    learn(0, 'tuner', 'favourite 00-06 UTC off', '34 trades, 32 wins, $-3.42 paying 1c more'),
    learn(0, 'tuner', 'chart on', '110 replay trades, 82 wins'),
    learn(0, 'scorecard', '1220 windows replayed', '[]'),
    learn(
      0,
      'hermes',
      'Hermes tune 20261207-2105 in force',
      '{"min_edge_c":10,"quiet_hours":[22,23]}',
    ),
    learn(60, 'tuner', 'favourite 00-06 UTC on', '40 trades, 39 wins, $+2.10 paying 1c more'),
    learn(60, 'scorecard', '1224 windows replayed', SCORES),
    { ...learn(61, 'x', 'a status row', ''), kind: 'status' } as KalshirustEvent,
  ]);

  it('lists every change newest first and leaves the scorecards out of the log', () => {
    expect(log.notes.map((n) => n.headline)).toEqual([
      'favourite 00-06 UTC on',
      'Rules in force',
      'favourite 00-06 UTC off',
      'chart on',
      'Hermes tune 20261207-2105 in force',
    ]);
  });

  it('keeps one standing decision per subject, the latest', () => {
    expect(log.decisions.map((n) => n.headline)).toEqual(['favourite 00-06 UTC on', 'chart on']);
  });

  it('reads the newest scorecard and how much was replayed', () => {
    expect(log.windowsReplayed).toBe(1224);
    expect(log.scorecard).toEqual([
      {
        rule: 'pullback',
        real: true,
        entries: 19,
        windows: 4,
        winRate: 1,
        avgPriceCents: 74,
        pnlCents: 4512,
        windowNetLower: 5.87,
        proven: false,
      },
      {
        rule: 'chart',
        real: false,
        entries: 13,
        windows: 12,
        winRate: 0.5385,
        avgPriceCents: 65,
        pnlCents: -1200,
        windowNetLower: null,
        proven: false,
      },
    ]);
  });

  it('splits the rules line and reads the tune in force', () => {
    expect(log.rules).toEqual(['Stake flat', 'Every position holds to the close']);
    expect(log.tune?.version).toBe('20261207-2105');
    expect(log.tune?.params).toEqual([
      ['min_edge_c', '10'],
      ['quiet_hours', '22, 23'],
    ]);
  });

  it('writes the evidence of a tune and of the rules line as a sentence', () => {
    expect(log.notes.find((n) => n.topic === 'hermes')?.evidence).toBe(
      'min_edge_c 10, quiet_hours 22, 23',
    );
    expect(log.notes.find((n) => n.topic === 'rules')?.evidence).toBe(
      'Stake flat; Every position holds to the close',
    );
  });

  it('is empty before the bot has written anything', () => {
    const none = learningLog([]);
    expect(none.notes).toEqual([]);
    expect(none.scorecard).toEqual([]);
    expect(none.tune).toBeNull();
    expect(none.windowsReplayed).toBeNull();
  });
});
