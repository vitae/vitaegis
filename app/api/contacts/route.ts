import { NextRequest, NextResponse } from 'next/server';
import { EMAIL_CONSENT_TEXT, SMS_CONSENT_TEXT, parseContact } from '@/lib/contacts';
import { clientIp, rateLimit, tooMany } from '@/lib/rate-limit';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

/** POST the /form fields → { ok: true }. A repeat email updates the same row. */
export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  const limit = rateLimit(`contacts:${ip}`, 6, 10 * 60_000);
  if (!limit.ok) return tooMany('Too many tries. Wait a few minutes.', limit.retryAfterS);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.website === 'string' && body.website) return NextResponse.json({ ok: true });
  const parsed = parseContact(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const admin = supabaseAdmin();
  if (!admin) return NextResponse.json({ error: 'Sign-ups are not open yet' }, { status: 503 });

  const c = parsed.value;
  const now = new Date().toISOString();
  const consent = [c.email_opt_in && EMAIL_CONSENT_TEXT, c.sms_opt_in && SMS_CONSENT_TEXT]
    .filter(Boolean)
    .join(' | ');
  // Only fields the person filled in overwrite an older row; consent is never silently dropped.
  const existing = await admin
    .from('contacts')
    .select('id,email_opt_in,sms_opt_in')
    .ilike('email', c.email)
    .maybeSingle();
  const row = {
    ...Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null && v !== '')),
    email_opt_in: c.email_opt_in || existing.data?.email_opt_in === true,
    sms_opt_in: c.sms_opt_in || existing.data?.sms_opt_in === true,
    ...(c.email_opt_in && { email_opt_in_at: now, unsubscribed_at: null }),
    ...(c.sms_opt_in && { sms_opt_in_at: now }),
    ...(consent && { consent_text: consent }),
    ip,
    user_agent: req.headers.get('user-agent')?.slice(0, 300) ?? null,
    updated_at: now,
  };
  const { error } = existing.data
    ? await admin.from('contacts').update(row).eq('id', existing.data.id)
    : await admin.from('contacts').insert({ ...row, source: 'form' });
  if (error) {
    console.error('[contacts] failed', error.message);
    return NextResponse.json({ error: 'Could not save that. Try again.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
