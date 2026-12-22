import { NextRequest, NextResponse } from 'next/server';
import { actorFor, db, fail, noStore, notConfigured } from '@/lib/live/server';
import { MESSAGE_PRICE_CENTS } from '@/lib/live/members';
import { stripe } from '@/lib/keycrate/access-server';
import { publicOrigin } from '@/lib/keycrate/public-origin';

export const dynamic = 'force-dynamic';

/** POST { count? } → { url } of a Checkout Session for 1 to 10 paid messages at $5 each. */
export async function POST(req: NextRequest) {
  const admin = db();
  if (!admin || !process.env.STRIPE_SECRET_KEY) return notConfigured();
  const actor = await actorFor(req, admin);
  if (!actor.userId || !actor.profile) return fail('Sign in and pick a name first', 401);
  const b = (await req
    .clone()
    .json()
    .catch(() => null)) as { count?: unknown } | null;
  const count = Number.isInteger(b?.count) ? Math.min(10, Math.max(1, b!.count as number)) : 1;
  try {
    const origin = await publicOrigin(req);
    const metadata = { app: 'live_msg', user_id: actor.userId };
    const session = await stripe().checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          quantity: count,
          price_data: {
            currency: 'usd',
            unit_amount: MESSAGE_PRICE_CENTS,
            product_data: { name: 'VITAEGIS LIVE chat message' },
          },
        },
      ],
      client_reference_id: actor.userId,
      metadata,
      payment_intent_data: { metadata },
      success_url: `${origin}/live?msg=thanks`,
      cancel_url: `${origin}/live`,
    });
    if (!session.url) throw new Error('no checkout url');
    return NextResponse.json({ url: session.url }, { headers: noStore });
  } catch (err) {
    console.error('[live] message pack checkout failed', err);
    return fail('Could not start checkout', 500);
  }
}
