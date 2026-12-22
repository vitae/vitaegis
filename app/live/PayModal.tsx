'use client';

import { loadStripe } from '@stripe/stripe-js';
import { EmbeddedCheckout, EmbeddedCheckoutProvider } from '@stripe/react-stripe-js';
import { useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import styles from './live.module.css';

const key = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;

/** Stripe's own checkout form, inside the /live window. Nothing is credited here; the signed webhook does that. */
export default function PayModal({
  clientSecret,
  onClose,
  onDone,
}: {
  clientSecret: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const stripePromise = useMemo(() => (key ? loadStripe(key) : null), []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return createPortal(
    <div className={styles.payBack} role="dialog" aria-modal="true" onClick={onClose}>
      <div className={styles.payBox} onClick={(e) => e.stopPropagation()}>
        <button type="button" className={styles.payClose} onClick={onClose} aria-label="close">
          ×
        </button>
        {stripePromise ? (
          <EmbeddedCheckoutProvider
            stripe={stripePromise}
            options={{ clientSecret, onComplete: onDone }}
          >
            <EmbeddedCheckout />
          </EmbeddedCheckoutProvider>
        ) : (
          <p style={{ color: '#000', padding: 24 }}>
            Payments are not configured (NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY).
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
}
