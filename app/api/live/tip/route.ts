import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { creditsForTip, validTipCents } from '@/lib/live/core';
import { actorFor, db, fail, noStore, notConfigured } from '@/lib/live/server';
import { stripe } from '@/lib/keycrate/access-server';
import { publicOrigin } from '@/lib/keycrate/public-origin';

export const dynamic = 'force-dynamic';

/**
 * POST { amountCents, message? } → { url } of a Stripe Checkout Session. Nothing is credited here:
 * only the signed webhook (lib/live/tip-webhook.ts) grants vote power, from the amount Stripe charged.
 */
export async function POST(req: NextRequest) {
  const admin = db();
  if (!admin || !process.env.STRIPE_SECRET_KEY) return notConfigured();
  const actor = await actorFor(req, admin);
  if (!actor.userId || !actor.profile) return fail('Sign in and pick a name to tip', 401);
  const b = (await req
    .clone()
    .json()
    .catch(() => null)) as {
    amountCents?: unknown;
    message?: unknown;
    returnPath?: unknown;
  } | null;
  const back = b?.returnPath === '/rmtp' ? '/rmtp' : '/live';
  const cents = validTipCents(b?.amountCents);
  if (!cents) return fail('Tips are $1 to $500');
  const message =
    typeof b?.message === 'string' ? b.message.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
  try {
    const origin = await publicOrigin(req);
    const metadata = {
      app: 'live_tip',
      user_id: actor.userId,
      display_name: actor.profile.display_name,
      message,
    };
    const session = await stripe().checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: cents,
            product_data: { name: `VITAEGIS LIVE tip (+${creditsForTip(cents)} vote power)` },
          },
        },
      ],
      client_reference_id: actor.userId,
      metadata,
      payment_intent_data: { metadata },
      success_url: `${origin}${back}?tip=thanks`,
      cancel_url: `${origin}${back}`,
    });
    if (!session.url) throw new Error('no checkout url');
    return NextResponse.json({ url: session.url }, { headers: noStore });
  } catch (err) {
    console.error('[live] tip checkout failed', err);
    return fail('Could not start checkout', 500);
  }
}
