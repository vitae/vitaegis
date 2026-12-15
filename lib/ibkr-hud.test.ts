import { describe, expect, it } from 'vitest';
import { describe as name, summarize, type IbkrEvent } from './ibkr-hud';

const NOW = new Date('2026-12-15T16:00:30Z');
let id = 0;
const ev = (
  kind: IbkrEvent['kind'],
  at: string,
  detail: Record<string, unknown>,
  key: string | null = null,
): IbkrEvent => ({
  id: ++id,
  at,
  kind,
  mode: 'SHADOW',
  idempotency_key: key,
  underlying: key ? 'SPY' : null,
  detail,
});

const LEGS = [
  { conid: 1, right: 'PUT', strike: 600, expiry: '2027-01-15', contracts: -1 },
  { conid: 2, right: 'PUT', strike: 595, expiry: '2027-01-15', contracts: 1 },
];

describe('ibkr hud', () => {
  it('names spreads the way a trader would', () => {
    const legs = LEGS.map(({ right, strike, expiry, contracts }) => ({
      right: right as 'PUT',
      strike,
      expiry,
      contracts,
    }));
    expect(name('vertical_spread', legs, -1.5)).toBe('bull put 595/600');
    expect(name('vertical_spread', legs, 1.5)).toBe('bear put 595/600');
    expect(name('iron_condor', [], -1)).toBe('iron condor ');
  });

  it('follows each intent to its decision and fill', () => {
    const s = summarize(
      [
        ev(
          'execution',
          '2026-12-15T16:00:05Z',
          { outcome: { Filled: { order_id: 'o', price: -1.5, steps_used: 1 } } },
          'a',
        ),
        ev(
          'intent',
          '2026-12-15T16:00:01Z',
          { structure: 'vertical_spread', legs: LEGS, limit_price: -1.5 },
          'a',
        ),
        ev('approved', '2026-12-15T16:00:02Z', { spreads: 2, max_loss_usd: 700 }, 'a'),
        ev(
          'intent',
          '2026-12-15T16:00:03Z',
          { structure: 'vertical_spread', legs: LEGS, limit_price: -1.5 },
          'b',
        ),
        ev(
          'rejected',
          '2026-12-15T16:00:04Z',
          { reason: 'stale', code: 'StaleData { what: "spot", age_secs: 40 }' },
          'b',
        ),
        ev('heartbeat', '2026-12-15T16:00:10Z', {
          ok: true,
          stream: true,
          net_liquidation_usd: 100000,
          day_pnl_usd: -12.5,
          week_pnl_usd: 40,
          calendar_loaded: true,
        }),
      ],
      NOW,
    );
    expect(s.engine.online).toBe(true);
    expect(s.engine.calendarLoaded).toBe(true);
    expect(s.account?.dayPnl).toBe(-12.5);
    expect(s.calls.map((c) => c.key)).toEqual(['b', 'a']);
    expect(s.calls[1]).toMatchObject({
      decision: 'approved',
      spreads: 2,
      maxLoss: 700,
      execution: 'filled @ -1.50',
      legs: 'bull put 595/600',
    });
    expect(s.calls[0]).toMatchObject({ decision: 'rejected', code: 'StaleData' });
    expect(s.counts).toEqual({ intents: 2, approved: 1, rejected: 1, filled: 1 });
    expect(s.rejects).toEqual([{ code: 'StaleData', count: 1 }]);
  });

  it('calls the engine offline after two quiet minutes or a failed heartbeat', () => {
    const old = summarize([ev('heartbeat', '2026-12-15T15:55:00Z', { ok: true })], NOW);
    expect(old.engine.online).toBe(false);
    expect(old.engine.ageSecs).toBe(330);
    const failed = summarize(
      [ev('heartbeat', '2026-12-15T16:00:20Z', { ok: false, error: 'gateway down' })],
      NOW,
    );
    expect(failed.engine.online).toBe(false);
    expect(failed.engine.error).toBe('gateway down');
    expect(failed.account).toBeNull();
  });

  it('shows nothing invented when there are no events', () => {
    const s = summarize([], NOW);
    expect(s.engine).toMatchObject({ online: false, lastSeen: null, ageSecs: null });
    expect(s.account).toBeNull();
    expect(s.calls).toEqual([]);
  });
});
