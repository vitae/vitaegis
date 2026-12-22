import { describe, expect, it } from 'vitest';
import { normalizePhone, parseContact } from './contacts';

const base = { first_name: ' Ana ', last_name: 'Lee', email: 'Ana@Example.com' };

describe('normalizePhone', () => {
  it('formats US numbers', () => {
    expect(normalizePhone('(808) 555-0100')).toBe('+18085550100');
    expect(normalizePhone('1-808-555-0100')).toBe('+18085550100');
  });
  it('accepts international and rejects junk', () => {
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(normalizePhone('12345')).toBeNull();
  });
});

describe('parseContact', () => {
  it('cleans and lowercases', () => {
    const r = parseContact({ ...base, phone: '808 555 0100', hometown: ' Hilo ' });
    expect(r).toMatchObject({
      ok: true,
      value: { first_name: 'Ana', email: 'ana@example.com', phone: '+18085550100', hometown: 'Hilo' },
    });
  });
  it('requires names and a valid email', () => {
    expect(parseContact({ ...base, first_name: '' }).ok).toBe(false);
    expect(parseContact({ ...base, email: 'nope' }).ok).toBe(false);
  });
  it('rejects bad phone, bad birthday, sms without phone', () => {
    expect(parseContact({ ...base, phone: '12' }).ok).toBe(false);
    expect(parseContact({ ...base, birthday: '2030-02-31' }).ok).toBe(false);
    expect(parseContact({ ...base, sms_opt_in: true }).ok).toBe(false);
  });
  it('only treats literal true as consent', () => {
    const r = parseContact({ ...base, email_opt_in: 'true' });
    expect(r.ok && r.value.email_opt_in).toBe(false);
  });
});
