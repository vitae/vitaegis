import 'server-only';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';

/** True when the event was a paid-message purchase (handled or a repeat); credits come from the verified amount. */
export async function handleLiveMsgEvent(event: Stripe.Event): Promise<boolean> {
  if (event.type !== 'checkout.session.completed') return false;
  const s = event.data.object as Stripe.Checkout.Session;
  if (s.metadata?.app !== 'live_msg') return false;
  if (s.payment_status !== 'paid' || !s.amount_total || !s.metadata.user_id) return true;
  const credits = Math.floor(s.amount_total / 500);
  if (credits < 1) return true;
  const admin = supabaseAdmin();
  if (!admin) throw new Error('Supabase service role is not configured');
  const { error } = await admin.rpc('live_credit_messages', {
    p_session: s.id,
    p_user: s.metadata.user_id,
    p_n: credits,
    p_livemode: event.livemode,
  });
  if (error) throw new Error(error.message);
  return true;
}
