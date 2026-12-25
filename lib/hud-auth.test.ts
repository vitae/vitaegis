import { randomBytes, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HUD_TOKEN_MS, issueToken, passwordMatches, tokenValid } from './hud-auth';

const salt = randomBytes(16);
const stored = `scrypt$${salt.toString('hex')}$${scryptSync('right horse', salt, 32).toString('hex')}`;

describe('hud auth', () => {
  it('accepts only the stored password', () => {
    expect(passwordMatches('right horse', stored)).toBe(true);
    expect(passwordMatches('wrong horse', stored)).toBe(false);
    expect(passwordMatches('right horse', undefined)).toBe(false);
    expect(passwordMatches('right horse', 'plain')).toBe(false);
  });

  it('issues tokens that expire and cannot be forged', () => {
    const now = 1_000_000;
    const token = issueToken(now, stored) as string;
    expect(tokenValid(token, now + 1000, stored)).toBe(true);
    expect(tokenValid(token, now + HUD_TOKEN_MS + 1, stored)).toBe(false);
    const [exp, mac] = token.split('.');
    expect(tokenValid(`${exp}.${'0'.repeat(64)}`, now, stored)).toBe(false);
    expect(tokenValid(`${Number(exp) + 99_999_999}.${mac}`, now, stored)).toBe(false);
    expect(tokenValid(token, now, 'scrypt$other$secret')).toBe(false);
    expect(tokenValid(null, now, stored)).toBe(false);
  });
});
