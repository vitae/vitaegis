import 'server-only';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';

const isoOrNull = (s: number | null | undefined) => (s ? new Date(s * 1000).toISOString() : null);

/**
 * True when the event belongs to the members subscription (handled), false when it is someone
 * else's. Status and period come from the signature-verified event. Throws so Stripe retries.
 */
export async function handleLiveSubEvent(event: Stripe.Event): Promise<boolean> {
  let sub: Stripe.Subscription | null = null;
  let userId: string | undefined;
  let customer: string | null = null;

  if (event.type === 'checkout.session.completed') {
    const s = event.data.object as Stripe.Checkout.Session;
    if (s.metadata?.app !== 'live_sub') return false;
    if (s.mode !== 'subscription' || !s.subscription) return true;
    userId = s.metadata.user_id;
    customer = typeof s.customer === 'string' ? s.customer : (s.customer?.id ?? null);
    const subId = typeof s.subscription === 'string' ? s.subscription : s.subscription.id;
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('Stripe key missing');
    const StripeCtor = (await import('stripe')).default;
    sub = await new StripeCtor(key, { apiVersion: '2023-10-16' }).subscriptions.retrieve(subId);
  } else if (
    event.type === 'customer.subscription.updated' ||
    event.type === 'customer.subscription.deleted'
  ) {
    sub = event.data.object as Stripe.Subscription;
    if (sub.metadata?.app !== 'live_sub') return false;
    userId = sub.metadata.user_id;
    customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  } else {
    return false;
  }

  if (!userId || !sub) return true;
  const admin = supabaseAdmin();
  if (!admin) throw new Error('Supabase service role is not configured');
  const { error } = await admin.from('live_members').upsert(
    {
      user_id: userId,
      status: sub.status,
      stripe_customer_id: customer,
      stripe_subscription_id: sub.id,
      current_period_end: isoOrNull(sub.current_period_end),
      livemode: event.livemode,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' },
  );
  if (error) throw new Error(error.message);
  return true;
}
