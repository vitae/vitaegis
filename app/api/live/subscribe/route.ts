import { NextRequest, NextResponse } from 'next/server';
import { actorFor, db, fail, noStore, notConfigured } from '@/lib/live/server';
import { MEMBER_PRICE_CENTS, isMember } from '@/lib/live/members';
import { stripe } from '@/lib/keycrate/access-server';
import { publicOrigin } from '@/lib/keycrate/public-origin';

export const dynamic = 'force-dynamic';

/** POST → { clientSecret } of an embedded Stripe Checkout Session for the $19.99/month members subscription. */
export async function POST(req: NextRequest) {
  const admin = db();
  if (!admin || !process.env.STRIPE_SECRET_KEY) return notConfigured();
  const actor = await actorFor(req, admin);
  if (!actor.userId || !actor.profile) return fail('Sign in and pick a name to subscribe', 401);
  if (await isMember(admin, actor.userId)) return fail('You are already a member', 409);
  try {
    const origin = await publicOrigin(req);
    const metadata = { app: 'live_sub', user_id: actor.userId };
    const session = await stripe().checkout.sessions.create({
      mode: 'subscription',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: MEMBER_PRICE_CENTS,
            recurring: { interval: 'month' },
            product_data: { name: 'VITAEGIS LIVE members: private chat' },
          },
        },
      ],
      client_reference_id: actor.userId,
      metadata,
      subscription_data: { metadata },
      ui_mode: 'embedded',
      redirect_on_completion: 'never',
    });
    if (!session.client_secret) throw new Error('no client secret');
    return NextResponse.json({ clientSecret: session.client_secret }, { headers: noStore });
  } catch (err) {
    console.error('[live] subscribe checkout failed', err);
    return fail('Could not start checkout', 500);
  }
}
