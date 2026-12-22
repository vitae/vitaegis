import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { handleKeyCrateEvent } from '@/lib/keycrate/billing-webhook';
import { handleLiveMsgEvent } from '@/lib/live/msg-webhook';
import { handleLiveSubEvent } from '@/lib/live/sub-webhook';
import { handleLiveTipEvent } from '@/lib/live/tip-webhook';

// Stripe secret key and webhook secret from env
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2023-10-16',
});

// Helper to buffer the raw request body
async function buffer(readable: ReadableStream<Uint8Array>) {
  const reader = readable.getReader();
  let chunks = [];
  let done, value;
  while (!done) {
    ({ done, value } = await reader.read());
    if (value) chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function POST(req: NextRequest) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  let event;

  try {
    const rawBody = await buffer(req.body!);
    const sig = req.headers.get('stripe-signature')!;
    event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret!);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Webhook signature verification failed:', message);
    return NextResponse.json({ error: `Webhook Error: ${message}` }, { status: 400 });
  }

  // KeyCrate subscriptions: checkout.session.completed and customer.subscription.* → kc_access.
  try {
    if (await handleKeyCrateEvent(stripe, event)) {
      return NextResponse.json({ received: true });
    }
  } catch (err) {
    // A 500 makes Stripe retry, so a brief Supabase outage doesn't lose a subscription.
    console.error(
      '[keycrate] webhook failed',
      event.type,
      event.id,
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json({ error: 'KeyCrate update failed' }, { status: 500 });
  }

  try {
    if (await handleLiveMsgEvent(event)) {
      return NextResponse.json({ received: true });
    }
  } catch (err) {
    console.error(
      '[live] message webhook failed',
      event.id,
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json({ error: 'Live message update failed' }, { status: 500 });
  }

  try {
    if (await handleLiveSubEvent(event)) {
      return NextResponse.json({ received: true });
    }
  } catch (err) {
    console.error('[live] sub webhook failed', event.id, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Live subscription update failed' }, { status: 500 });
  }

  try {
    if (await handleLiveTipEvent(event)) {
      return NextResponse.json({ received: true });
    }
  } catch (err) {
    console.error('[live] tip webhook failed', event.id, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Live tip update failed' }, { status: 500 });
  }

  // Handle the event
  switch (event.type) {
    case 'payment_intent.succeeded': {
      const paymentIntent = event.data.object;
      console.log('PaymentIntent was successful!', paymentIntent.id);
      break;
    }
    case 'payment_intent.payment_failed': {
      const paymentIntent = event.data.object;
      console.log('PaymentIntent failed.', paymentIntent.id);
      break;
    }
    // Add more event types as needed
    default:
      console.log(`Unhandled event type ${event.type}`);
  }

  return NextResponse.json({ received: true });
}
