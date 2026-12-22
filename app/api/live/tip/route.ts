import { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { creditsForTip, validTipCents } from '@/lib/live/core';
import { actorFor, db, fail, noStore, notConfigured } from '@/lib/live/server';
import { stripe } from '@/lib/keycrate/access-server';
import { publicOrigin } from '@/lib/keycrate/public-origin';

export const dynamic = 'force-dynamic';

/**
 * POST { amountCents, message? } → { clientSecret } of an embedded Stripe Checkout Session. Nothing is credited here:
 * only the signed webhook (lib/live/tip-webhook.ts) grants vote power, from the amount Stripe charged.
 */
export async function POST(req: NextRequest) {
  const admin = db();
  if (!admin || !process.env.STRIPE_SECRET_KEY) return notConfigured();
  const actor = await actorFor(req, admin);
  const b = (await req
    .clone()
    .json()
    .catch(() => null)) as {
    amountCents?: unknown;
    name?: unknown;
    message?: unknown;
    returnPath?: unknown;
  } | null;
  const back = '/live';
  const cents = validTipCents(b?.amountCents);
  if (!cents) return fail('Tips are $1 to $500');
  const message =
    typeof b?.message === 'string' ? b.message.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
  const typed =
    typeof b?.name === 'string'
      ? b.name
          .replace(/[^A-Za-z0-9_ ]/g, '')
          .trim()
          .slice(0, 20)
      : '';
  const name = actor.profile?.display_name ?? (typed || 'anonymous');
  try {
    const origin = await publicOrigin(req);
    const metadata = {
      app: 'live_tip',
      user_id: actor.userId ?? '',
      display_name: name,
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
      ...(actor.userId ? { client_reference_id: actor.userId } : {}),
      metadata,
      payment_intent_data: { metadata },
      ui_mode: 'embedded',
      redirect_on_completion: 'never',
    });
    if (!session.client_secret) throw new Error('no client secret');
    return NextResponse.json({ clientSecret: session.client_secret }, { headers: noStore });
  } catch (err) {
    console.error('[live] tip checkout failed', err);
    return fail('Could not start checkout', 500);
  }
}
