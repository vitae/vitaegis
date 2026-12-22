'use client';

import Link from 'next/link';
import { useState } from 'react';
import { EMAIL_CONSENT_TEXT, SMS_CONSENT_TEXT } from '@/lib/contacts';

const input =
  'w-full rounded-lg border border-white/15 bg-black/60 px-3 py-2.5 text-sm text-white placeholder:text-white/30 focus:border-vitae-green focus:outline-none';
const label = 'mb-1 block text-[11px] font-semibold uppercase tracking-[0.2em] text-white/60';

function Field({
  name,
  title,
  type = 'text',
  required,
  autoComplete,
  placeholder,
}: {
  name: string;
  title: string;
  type?: string;
  required?: boolean;
  autoComplete?: string;
  placeholder?: string;
}) {
  return (
    <div>
      <label htmlFor={name} className={label}>
        {title}
        {required && ' *'}
      </label>
      <input
        id={name}
        name={name}
        type={type}
        required={required}
        autoComplete={autoComplete}
        placeholder={placeholder}
        className={input}
      />
    </div>
  );
}

export default function ContactForm() {
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (state === 'busy') return;
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = Object.fromEntries(f.entries());
    body.email_opt_in = f.get('email_opt_in') === 'on';
    body.sms_opt_in = f.get('sms_opt_in') === 'on';
    setState('busy');
    setError('');
    try {
      const res = await fetch('/api/contacts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not save that. Try again.');
      setState('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that. Try again.');
      setState('idle');
    }
  }

  if (state === 'done') {
    return (
      <div className="py-6 text-center">
        <p className="text-2xl font-semibold text-vitae-green">You are in.</p>
        <p className="mt-3 text-sm font-light text-white/70">Thank you. We will be in touch.</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="first_name" title="First name" required autoComplete="given-name" />
        <Field name="last_name" title="Last name" required autoComplete="family-name" />
      </div>
      <Field name="email" title="Email" type="email" required autoComplete="email" />
      <Field name="phone" title="Cell phone" type="tel" autoComplete="tel" placeholder="(808) 555-0100" />
      <Field name="address_line1" title="Street address" autoComplete="address-line1" />
      <Field name="address_line2" title="Apt, suite, unit" autoComplete="address-line2" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="city" title="City" autoComplete="address-level2" />
        <Field name="region" title="State / region" autoComplete="address-level1" />
        <Field name="postal_code" title="Zip / postal code" autoComplete="postal-code" />
        <Field name="country" title="Country" autoComplete="country-name" />
      </div>
      <Field name="hometown" title="Hometown" />
      <Field name="birthday" title="Birthday" type="date" autoComplete="bday" />
      <div>
        <label htmlFor="interests" className={label}>
          What are you into?
        </label>
        <textarea id="interests" name="interests" rows={3} maxLength={500} className={input} />
      </div>

      <div className="absolute -left-[9999px]" aria-hidden="true">
        <input name="website" tabIndex={-1} autoComplete="off" />
      </div>

      <fieldset className="space-y-3 rounded-lg border border-vitae-green/15 p-4 text-xs font-light leading-relaxed text-white/70">
        <label className="flex gap-3">
          <input type="checkbox" name="email_opt_in" className="mt-1 accent-[#00ff00]" />
          <span>{EMAIL_CONSENT_TEXT}</span>
        </label>
        <label className="flex gap-3">
          <input type="checkbox" name="sms_opt_in" className="mt-1 accent-[#00ff00]" />
          <span>{SMS_CONSENT_TEXT}</span>
        </label>
        <p className="text-white/50">
          We store what you enter here so we can keep track of our community. We never sell it.{' '}
          <Link href="/privacy" className="text-vitae-green hover:underline">
            Privacy policy
          </Link>
          .
        </p>
      </fieldset>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={state === 'busy'}
        className="w-full rounded-lg border border-vitae-green bg-vitae-green/10 py-3 text-sm font-semibold uppercase tracking-[0.2em] text-vitae-green transition hover:bg-vitae-green/20 disabled:opacity-50"
      >
        {state === 'busy' ? 'Sending…' : 'Join'}
      </button>
    </form>
  );
}
