import { afterEach, describe, expect, it } from 'vitest';
import {
  badgeFor,
  banActive,
  cleanBody,
  creditsForTip,
  pct,
  slowModeVerdict,
  validTipCents,
} from './core';

describe('live core', () => {
  afterEach(() => {
    delete process.env.LIVE_CREDITS_PER_DOLLAR;
  });

  it('cleans bodies', () => {
    expect(cleanBody('  hi\u0000   there\u202e ')).toBe('hi there');
    expect(cleanBody(5)).toBe('');
    expect(cleanBody('x'.repeat(400))).toHaveLength(300);
  });

  it('picks the right badge', () => {
    expect(badgeFor('user', 0, true)).toBe('OWNER');
    expect(badgeFor('mod', 9999, false)).toBe('MOD');
    expect(badgeFor('vip', 0, false)).toBe('VIP');
    expect(badgeFor('user', 500, false)).toBe('SUPPORTER');
    expect(badgeFor('user', 499, false)).toBeNull();
  });

  it('turns tips into credits', () => {
    expect(creditsForTip(550)).toBe(5);
    process.env.LIVE_CREDITS_PER_DOLLAR = '2';
    expect(creditsForTip(550)).toBe(11);
  });

  it('only accepts sane tip amounts', () => {
    expect(validTipCents(500)).toBe(500);
    expect(validTipCents(99)).toBeNull();
    expect(validTipCents(50_001)).toBeNull();
    expect(validTipCents('500')).toBeNull();
    expect(validTipCents(5.5)).toBeNull();
  });

  it('applies slow mode, with mods exempt', () => {
    expect(slowModeVerdict(10, 1000, 4000, false)).toEqual({ ok: false, waitS: 7 });
    expect(slowModeVerdict(10, 1000, 12000, false)).toEqual({ ok: true });
    expect(slowModeVerdict(10, 1000, 4000, true)).toEqual({ ok: true });
    expect(slowModeVerdict(0, 1000, 1001, false)).toEqual({ ok: true });
  });

  it('knows when a ban or timeout is active', () => {
    expect(banActive(null, 0)).toBe(true);
    expect(banActive('2026-12-22T00:10:00Z', Date.parse('2026-12-22T00:00:00Z'))).toBe(true);
    expect(banActive('2026-12-22T00:10:00Z', Date.parse('2026-12-22T01:00:00Z'))).toBe(false);
  });

  it('rounds percentages', () => {
    expect(pct(1, 3)).toBe(33);
    expect(pct(0, 0)).toBe(0);
  });
});
