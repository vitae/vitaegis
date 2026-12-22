import { normalizeEmail } from '@/lib/vitae/tools';

export const EMAIL_CONSENT_TEXT =
  'I agree to receive emails from Vitaegis. I can unsubscribe at any time.';
export const SMS_CONSENT_TEXT =
  'I agree to receive recurring text messages from Vitaegis at the number above. Consent is not a condition of anything. Message and data rates may apply. Reply STOP to cancel.';

export interface ContactInput {
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  region: string | null;
  postal_code: string | null;
  country: string | null;
  hometown: string | null;
  birthday: string | null;
  interests: string | null;
  email_opt_in: boolean;
  sms_opt_in: boolean;
}

type Result = { ok: true; value: ContactInput } | { ok: false; error: string };

function text(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.replace(/\s+/g, ' ').trim();
  return v ? v.slice(0, max) : null;
}

/** Digits only; 10 digits become +1 (US), 11 starting with 1 likewise, else + and 8-15 digits. */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (raw.trim().startsWith('+') && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return null;
}

function normalizeBirthday(raw: unknown): string | null | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return undefined;
  const year = d.getUTCFullYear();
  return year >= 1900 && d.getTime() <= Date.now() ? raw : undefined;
}

export function parseContact(body: Record<string, unknown>): Result {
  const first_name = text(body.first_name, 80);
  const last_name = text(body.last_name, 80);
  if (!first_name || !last_name) return { ok: false, error: 'Enter your first and last name.' };
  const email = normalizeEmail(body.email);
  if (!email) return { ok: false, error: 'That does not look like an email address.' };
  const phoneRaw = typeof body.phone === 'string' ? body.phone.trim() : '';
  const phone = normalizePhone(phoneRaw);
  if (phoneRaw && !phone) return { ok: false, error: 'That does not look like a phone number.' };
  const birthday = normalizeBirthday(body.birthday);
  if (birthday === undefined) return { ok: false, error: 'That birthday is not a valid date.' };
  const sms_opt_in = body.sms_opt_in === true;
  if (sms_opt_in && !phone) return { ok: false, error: 'Enter a cell phone number to get texts.' };
  return {
    ok: true,
    value: {
      first_name,
      last_name,
      email,
      phone,
      address_line1: text(body.address_line1, 200),
      address_line2: text(body.address_line2, 200),
      city: text(body.city, 100),
      region: text(body.region, 100),
      postal_code: text(body.postal_code, 20),
      country: text(body.country, 100),
      hometown: text(body.hometown, 120),
      birthday,
      interests: text(body.interests, 500),
      email_opt_in: body.email_opt_in === true,
      sms_opt_in,
    },
  };
}
