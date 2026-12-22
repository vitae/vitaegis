import 'server-only';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';
import { creditsForTip } from './core';

const TIP_EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
]);

/**
 * True when the event was a live tip (handled or ignored as a repeat); false when it is someone
 * else's. Amount, currency and paid state come from the signature-verified event, never the client.
 * Throws so Stripe retries when Supabase is down.
 */
export async function handleLiveTipEvent(event: Stripe.Event): Promise<boolean> {
  if (!TIP_EVENTS.has(event.type)) return false;
  const session = event.data.object as Stripe.Checkout.Session;
  if (session.metadata?.app !== 'live_tip') return false;
  if (session.payment_status !== 'paid' || !session.amount_total) return true;
  const admin = supabaseAdmin();
  if (!admin) throw new Error('Supabase service role is not configured');
  const { error } = await admin.rpc('live_credit_tip', {
    p_session: session.id,
    p_user: session.metadata.user_id || null,
    p_name: (session.metadata.display_name || 'anonymous').slice(0, 20),
    p_cents: session.amount_total,
    p_currency: session.currency ?? 'usd',
    p_message: (session.metadata.message ?? '').slice(0, 140),
    p_credits: creditsForTip(session.amount_total),
    p_livemode: event.livemode,
  });
  if (error) throw new Error(error.message);
  return true;
}
