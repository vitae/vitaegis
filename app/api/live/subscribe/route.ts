import { NextRequest, NextResponse } from 'next/server';
import { actorFor, db, fail, noStore, notConfigured } from '@/lib/live/server';
import { MEMBER_PRICE_CENTS, isMember } from '@/lib/live/members';
import { stripe } from '@/lib/keycrate/access-server';
import { publicOrigin } from '@/lib/keycrate/public-origin';

export const dynamic = 'force-dynamic';

/** POST → { url } of a Stripe Checkout Session for the $9.99/month members subscription. */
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
      success_url: `${origin}/live?sub=thanks`,
      cancel_url: `${origin}/live`,
    });
    if (!session.url) throw new Error('no checkout url');
    return NextResponse.json({ url: session.url }, { headers: noStore });
  } catch (err) {
    console.error('[live] subscribe checkout failed', err);
    return fail('Could not start checkout', 500);
  }
}
