'use client';

// Buy UP or Buy DOWN on the current window with $5, $10 or $20. The request is queued for the bot,
// which holds the Kalshi key and places it within about a second.

import { useEffect, useRef, useState } from 'react';
import { KEY_STORAGE } from '@/components/admin/AdminShell';
import { kalshiFeeCents } from '@/lib/kalshi';
import { signedDollars } from '@/lib/kalshirust';
import { cents } from './ui';

type Side = 'yes' | 'no';
interface Order {
  id: string;
  status: 'pending' | 'placing' | 'filled' | 'failed';
  message: string | null;
}

const STAKES = [5, 10, 20];
const ARM_MS = 4000;
const POLL_MS = 700;
const GIVE_UP_MS = 25_000;
const CUSHION_CENTS = 2;

/** What a stake makes if its side wins, after the fee: the bot sizes the order at the ask plus its cushion. */
export function winCents(stake: number, priceCents: number | null): number | null {
  if (priceCents == null || priceCents < 1 || priceCents > 99) return null;
  const count = Math.floor((stake * 100) / Math.min(99, priceCents + CUSHION_CENTS));
  if (count < 1) return null;
  return count * (100 - priceCents) - kalshiFeeCents(count, priceCents);
}

export default function BuyPanel({
  ticker,
  upCents,
  downCents,
  left,
}: {
  ticker: string | null;
  upCents: number | null;
  downCents: number | null;
  left: number;
}) {
  const [key, setKey] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [stake, setStake] = useState(5);
  const [armed, setArmed] = useState<Side | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const disarm = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    try {
      setKey(localStorage.getItem(KEY_STORAGE));
    } catch {
      /* private mode */
    }
    return () => clearTimeout(disarm.current);
  }, []);

  const buy = async (side: Side) => {
    if (!ticker || !key) return;
    setBusy(true);
    setArmed(null);
    const label = `${side === 'yes' ? 'UP' : 'DOWN'} $${stake}`;
    setNote({ ok: true, text: `Sending ${label}…` });
    const headers = { 'Content-Type': 'application/json', 'x-admin-key': key };
    try {
      const res = await fetch('/api/kalshirust/order', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ticker, side, dollars: stake }),
      });
      const reply = (await res.json()) as { order?: Order; error?: string };
      if (!res.ok || !reply.order) {
        if (res.status === 403) setKey(null);
        throw new Error(
          res.status === 403 ? 'Admin key rejected (403)' : reply.error || `HTTP ${res.status}`,
        );
      }
      const started = Date.now();
      let order = reply.order;
      while (order.status === 'pending' || order.status === 'placing') {
        if (Date.now() - started > GIVE_UP_MS) {
          throw new Error('The bot did not pick the order up. It expires unplaced after 20 s.');
        }
        await new Promise((r) => setTimeout(r, POLL_MS));
        const poll = await fetch(`/api/kalshirust/order?id=${order.id}`, { headers });
        const next = (await poll.json()) as { order?: Order };
        if (poll.ok && next.order) order = next.order;
      }
      setNote({
        ok: order.status === 'filled',
        text: `${label}: ${order.message ?? order.status}`,
      });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : 'Request failed.' });
    } finally {
      setBusy(false);
    }
  };

  const press = (side: Side) => {
    clearTimeout(disarm.current);
    if (armed === side) {
      void buy(side);
      return;
    }
    setArmed(side);
    disarm.current = setTimeout(() => setArmed(null), ARM_MS);
  };

  const closed = !ticker || left < 6;
  const button = (side: Side) => {
    const up = side === 'yes';
    const price = up ? upCents : downCents;
    const on = armed === side;
    const win = winCents(stake, price);
    return (
      <button
        type="button"
        disabled={busy || closed}
        onClick={() => press(side)}
        className={`flex-1 rounded-xl px-4 py-3 text-base font-bold uppercase tracking-[0.12em] transition disabled:opacity-40 sm:flex-none sm:min-w-[13rem] ${
          on
            ? 'bg-vitae-yellow text-black'
            : up
              ? 'bg-vitae-green text-black hover:brightness-110'
              : 'bg-vitae-red text-white hover:brightness-110'
        }`}
      >
        {on
          ? `Tap again: ${up ? 'UP' : 'DOWN'} $${stake}`
          : `${up ? '▲ Buy UP' : '▼ Buy DOWN'} $${stake}`}
        <span className="ml-2 text-xs font-semibold opacity-80">{cents(price)}</span>
        <span className="mt-0.5 block text-xs font-semibold normal-case tracking-normal opacity-90">
          {win == null ? 'no price yet' : `${signedDollars(win)} if it wins`}
        </span>
      </button>
    );
  };

  return (
    <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] p-3">
      {!key ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const k = draft.trim();
            if (!k) return;
            setKey(k);
            setDraft('');
            try {
              localStorage.setItem(KEY_STORAGE, k);
            } catch {
              /* private mode */
            }
          }}
        >
          <label htmlFor="buy-admin-key" className="text-xs text-white/60">
            Admin key to trade from here
          </label>
          <input
            id="buy-admin-key"
            type="password"
            autoComplete="off"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-white/20 bg-black px-3 py-2 text-sm text-white"
          />
          <button
            type="submit"
            className="rounded-lg bg-vitae-green px-4 py-2 text-sm font-semibold text-black"
          >
            Unlock
          </button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <div
            className="flex rounded-lg border border-white/15 text-sm font-semibold"
            role="group"
            aria-label="Stake"
          >
            {STAKES.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={stake === s}
                onClick={() => {
                  setStake(s);
                  setArmed(null);
                }}
                className={`px-4 py-2.5 first:rounded-l-lg last:rounded-r-lg ${stake === s ? 'bg-white text-black' : 'text-white/60 hover:text-white'}`}
              >
                ${s}
              </button>
            ))}
          </div>
          <div className="flex flex-1 flex-wrap gap-3">
            {button('yes')}
            {button('no')}
          </div>
        </div>
      )}
      <p
        role="status"
        className={`mt-2 text-xs ${note ? (note.ok ? 'text-vitae-green' : 'text-vitae-red') : 'text-white/60'}`}
      >
        {note?.text ??
          (closed
            ? 'Waiting for the next window.'
            : 'Real money. Tap a side, then tap again within 4 s to send it at the current ask.')}
      </p>
    </div>
  );
}
