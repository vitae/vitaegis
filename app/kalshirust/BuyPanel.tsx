'use client';

// Buy UP or Buy DOWN on the current window with $5, $10 or $20, one tap. The request is queued for the bot,
// which holds the Kalshi key and places it within about a second. With a limit price the bot waits until
// the side is offered at that price or under and buys it there; a waiting order can be cancelled.
// Cash out sells what is held on a side at the current bid: the button shows what comes back now, what was
// bet, and what the position pays if it is held and wins.

import { useEffect, useState } from 'react';
import { HUD_HEADER, clearHudToken, readHudToken, unlockHud } from './hudKey';
import { kalshiFeeCents } from '@/lib/kalshi';
import { signedDollars } from '@/lib/kalshirust';
import { cents } from './ui';

type Side = 'yes' | 'no';
interface Order {
  id: string;
  status: 'pending' | 'placing' | 'waiting' | 'filled' | 'failed' | 'cancelled';
  message: string | null;
}

const HUD_BUYS = false;
const HUD_CASHOUT = true;

const STAKES = [5, 10, 20];
const POLL_MS = 700;
const GIVE_UP_MS = 25_000;
const WAIT_POLL_MS = 1500;
const CUSHION_CENTS = 3;
const SOLD_POLL_MS = 10_000;
const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;

/**
 * What a stake makes if its side wins, after the fee: the bot sizes the order at the ask plus its cushion,
 * or with a limit at the limit itself, which is also the most it pays.
 */
export function winCents(
  stake: number,
  priceCents: number | null,
  limitCents: number | null = null,
): number | null {
  const price = limitCents ?? priceCents;
  if (price == null || price < 1 || price > 99) return null;
  const count = Math.floor((stake * 100) / (limitCents ?? Math.min(99, price + CUSHION_CENTS)));
  if (count < 1) return null;
  return count * (100 - price) - kalshiFeeCents(count, price);
}

export interface Holding {
  side: Side;
  count: number;
  /** What those contracts cost, fees in. */
  betCents: number;
  /** What selling them at the bid brings back after the fee; null with no bid. */
  cashCents: number | null;
  /** What they pay if the side wins: $1 a contract. */
  payoutCents: number;
}

/**
 * What is held on each side of the window and what cashing it out brings now. `bought` is the live trades on the
 * window, `sold` the contracts already cashed out by side; the bet is scaled to the contracts still held.
 */
export function holdings(
  bought: {
    side: Side | null;
    count: number | null;
    costCents: number | null;
    feeCents: number | null;
  }[],
  sold: Record<Side, number>,
  bids: Record<Side, number | null>,
): Holding[] {
  return (['yes', 'no'] as Side[]).flatMap((side) => {
    const rows = bought.filter((t) => t.side === side && (t.count ?? 0) > 0);
    const total = rows.reduce((n, t) => n + (t.count ?? 0), 0);
    const count = total - Math.min(total, sold[side]);
    if (count < 1) return [];
    const paid = rows.reduce((c, t) => c + (t.costCents ?? 0) + (t.feeCents ?? 0), 0);
    const bid = bids[side];
    return [
      {
        side,
        count,
        betCents: Math.round((paid * count) / total),
        cashCents:
          bid == null || bid < 1 || bid > 99 ? null : count * bid - kalshiFeeCents(count, bid),
        payoutCents: count * 100,
      },
    ];
  });
}

/** The limit a typed price asks for: whole cents from 1 to 99, or none when the box is empty or not a price. */
export function parseLimit(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,2}$/.test(t)) return null;
  const c = Number(t);
  return c >= 1 && c <= 99 ? c : null;
}

export default function BuyPanel({
  ticker,
  upCents,
  downCents,
  upBidCents,
  downBidCents,
  bought,
  left,
}: {
  ticker: string | null;
  upCents: number | null;
  downCents: number | null;
  upBidCents: number | null;
  downBidCents: number | null;
  bought: Parameters<typeof holdings>[0];
  left: number;
}) {
  const [key, setKey] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [stake, setStake] = useState(5);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setKey(readHudToken());
  }, []);

  const [limitText, setLimitText] = useState('');
  const [waiting, setWaiting] = useState<{ id: string; label: string } | null>(null);
  const limit = parseLimit(limitText);

  // A limit buy the bot is holding: watch it until it fills, fails, or is cancelled.
  useEffect(() => {
    if (!waiting || !key) return;
    const timer = setInterval(async () => {
      try {
        const poll = await fetch(`/api/kalshirust/order?id=${waiting.id}`, {
          headers: { [HUD_HEADER]: key },
        });
        const next = (await poll.json()) as { order?: Order };
        const order = poll.ok ? next.order : undefined;
        if (!order) return;
        const text = `${waiting.label}: ${order.message ?? order.status}`;
        if (order.status === 'waiting' || order.status === 'placing') {
          setNote({ ok: true, text });
          return;
        }
        setNote({ ok: order.status === 'filled', text });
        setWaiting(null);
      } catch {
        /* the next poll tries again */
      }
    }, WAIT_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, key]);

  // Contracts already cashed out on this window, so a sold position stops showing as held.
  const [sold, setSold] = useState<Record<Side, number>>({ yes: 0, no: 0 });
  const [soldTick, setSoldTick] = useState(0);
  useEffect(() => {
    setSold({ yes: 0, no: 0 });
  }, [ticker]);
  useEffect(() => {
    if (!ticker || !key) return;
    let stopped = false;
    const read = async () => {
      try {
        const res = await fetch(`/api/kalshirust/order?ticker=${encodeURIComponent(ticker)}`, {
          headers: { [HUD_HEADER]: key },
        });
        const body = (await res.json()) as { sold?: Record<Side, number> };
        if (!stopped && res.ok && body.sold) setSold(body.sold);
      } catch {
        /* the next read tries again */
      }
    };
    void read();
    const timer = setInterval(read, SOLD_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [ticker, key, soldTick]);
  const held = holdings(bought, sold, { yes: upBidCents, no: downBidCents });

  const cashOut = async (h: Holding) => {
    if (!ticker || !key) return;
    setBusy(true);
    const label = `Cash out ${h.side === 'yes' ? 'UP' : 'DOWN'}`;
    setNote({ ok: true, text: `${label}: selling ${h.count} contracts…` });
    const headers = { 'Content-Type': 'application/json', [HUD_HEADER]: key };
    try {
      const res = await fetch('/api/kalshirust/order', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ticker, side: h.side, action: 'cashout' }),
      });
      const reply = (await res.json()) as { order?: Order; error?: string };
      if (!res.ok || !reply.order) {
        if (res.status === 403) {
          clearHudToken();
          setKey(null);
        }
        throw new Error(
          res.status === 403
            ? 'Locked: enter the password again'
            : reply.error || `HTTP ${res.status}`,
        );
      }
      const started = Date.now();
      let order = reply.order;
      while (order.status === 'pending' || order.status === 'placing') {
        if (Date.now() - started > GIVE_UP_MS) {
          throw new Error('The bot did not pick the cash-out up. It expires unsold after 20 s.');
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
      setSoldTick((n) => n + 1);
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : 'Request failed.' });
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!waiting || !key) return;
    const res = await fetch(`/api/kalshirust/order?id=${waiting.id}`, {
      method: 'DELETE',
      headers: { [HUD_HEADER]: key },
    }).catch(() => null);
    if (res?.ok) {
      setNote({ ok: false, text: `${waiting.label}: cancelled` });
      setWaiting(null);
    } else {
      setNote({ ok: false, text: `${waiting.label}: not cancelled, the bot may be placing it` });
    }
  };

  const buy = async (side: Side) => {
    if (!ticker || !key) return;
    setBusy(true);
    const label = `${side === 'yes' ? 'UP' : 'DOWN'} $${stake}${limit == null ? '' : ` at ${limit}c or less`}`;
    setNote({ ok: true, text: `Sending ${label}…` });
    const headers = { 'Content-Type': 'application/json', [HUD_HEADER]: key };
    try {
      const res = await fetch('/api/kalshirust/order', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ticker,
          side,
          dollars: stake,
          ...(limit == null ? {} : { limitCents: limit }),
        }),
      });
      const reply = (await res.json()) as { order?: Order; error?: string };
      if (!res.ok || !reply.order) {
        if (res.status === 403) {
          clearHudToken();
          setKey(null);
        }
        throw new Error(
          res.status === 403
            ? 'Locked: enter the password again'
            : reply.error || `HTTP ${res.status}`,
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
      if (order.status === 'waiting') setWaiting({ id: order.id, label });
      setNote({
        ok: order.status === 'filled' || order.status === 'waiting',
        text: `${label}: ${order.message ?? order.status}`,
      });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : 'Request failed.' });
    } finally {
      setBusy(false);
    }
  };

  const closed = !ticker || left < 6;
  const button = (side: Side) => {
    const up = side === 'yes';
    const price = up ? upCents : downCents;
    const win = winCents(stake, price, limit);
    return (
      <button
        type="button"
        disabled={busy || closed || waiting != null}
        onClick={() => void buy(side)}
        className={`flex-1 rounded-xl px-4 py-3 text-base font-bold uppercase tracking-[0.12em] transition disabled:opacity-40 sm:flex-none sm:min-w-[13rem] ${
          up
            ? 'bg-vitae-green text-black hover:brightness-110'
            : 'bg-vitae-red text-white hover:brightness-110'
        }`}
      >
        {`${up ? '▲ Buy UP' : '▼ Buy DOWN'} $${stake}`}
        <span className="ml-2 text-xs font-semibold opacity-80">
          {limit == null ? cents(price) : `at ${limit}c or less (now ${cents(price)})`}
        </span>
        <span className="mt-0.5 block text-xs font-semibold normal-case tracking-normal opacity-90">
          {win == null ? 'no price yet' : `${signedDollars(win)} if it wins`}
        </span>
      </button>
    );
  };

  return (
    <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] p-3">
      {HUD_CASHOUT && !key ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const typed = draft.trim();
            if (!typed) return;
            setNote(null);
            void unlockHud(typed)
              .then((token) => {
                setKey(token);
                setDraft('');
              })
              .catch((e) =>
                setNote({ ok: false, text: e instanceof Error ? e.message : 'Wrong password' }),
              );
          }}
        >
          <label htmlFor="buy-admin-key" className="text-xs text-white/60">
            Password to cash out from here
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
          {note && !note.ok && <p className="w-full text-xs text-vitae-red">{note.text}</p>}
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {HUD_BUYS && (
            <>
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
                    onClick={() => setStake(s)}
                    className={`px-4 py-2.5 first:rounded-l-lg last:rounded-r-lg ${stake === s ? 'bg-white text-black' : 'text-white/60 hover:text-white'}`}
                  >
                    ${s}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-2 text-xs text-white/60">
                Limit
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={2}
                  placeholder="none"
                  aria-label="Limit price in cents, empty to buy at the current ask"
                  value={limitText}
                  onChange={(e) => setLimitText(e.target.value.replace(/\D/g, ''))}
                  className="w-16 rounded-lg border border-white/20 bg-black px-2 py-2.5 text-center text-sm text-white"
                />
                c
              </label>
            </>
          )}
          <div className="flex basis-full flex-wrap gap-3">
            {HUD_BUYS ? (
              <>
                {button('yes')}
                {button('no')}
              </>
            ) : (
              <p className="basis-full text-xs text-white/60">
                Manual buys are off. The bot still trades real money on its own.
              </p>
            )}
            {held.length === 0 && (
              <div className="flex-1 rounded-xl border border-white/15 bg-black/40 px-4 py-3 text-sm sm:flex-none sm:min-w-[13rem]">
                <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/60">
                  This window&apos;s bet
                </p>
                <p className="mt-1 font-semibold text-white/60">No live bet this window</p>
              </div>
            )}
            {held.map((h) => {
              const bid = h.side === 'yes' ? upBidCents : downBidCents;
              const ask = h.side === 'yes' ? upCents : downCents;
              const chance = bid != null && ask != null ? (bid + ask) / 200 : null;
              const expected = chance == null ? null : chance * h.payoutCents - h.betCents;
              return (
                <div
                  key={`bet-${h.side}`}
                  className="flex-1 rounded-xl border border-vitae-yellow/40 bg-black/40 px-4 py-3 text-sm sm:flex-none sm:min-w-[15rem]"
                >
                  <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-vitae-yellow/80">
                    {`Bet on ${h.side === 'yes' ? 'UP' : 'DOWN'} · ${h.count} contracts`}
                  </p>
                  <p className="mt-1 font-semibold text-white">{`Bet ${dollars(h.betCents)}`}</p>
                  <p className="text-xs text-white/80">
                    Expected win{' '}
                    <span
                      className={
                        expected == null
                          ? 'text-white/60'
                          : expected >= 0
                            ? 'text-vitae-green'
                            : 'text-vitae-red'
                      }
                    >
                      {expected == null ? '—' : signedDollars(Math.round(expected))}
                    </span>
                    {chance == null ? '' : ` · market gives it ${Math.round(chance * 100)}%`}
                  </p>
                </div>
              );
            })}
            {HUD_CASHOUT && held.length === 0 && (
              <button
                type="button"
                disabled
                className="flex-1 rounded-xl bg-vitae-yellow px-4 py-3 text-base font-bold uppercase tracking-[0.12em] text-black opacity-40 sm:flex-none sm:min-w-[13rem]"
              >
                $ Cash out
                <span className="mt-0.5 block text-xs font-semibold normal-case tracking-normal opacity-90">
                  nothing held this window
                </span>
              </button>
            )}
            {held.map((h) => {
              const Tag = HUD_CASHOUT ? 'button' : 'div';
              return (
                <Tag
                  key={h.side}
                  {...(HUD_CASHOUT
                    ? {
                        type: 'button' as const,
                        disabled: busy || closed || h.cashCents == null,
                        onClick: () => void cashOut(h),
                      }
                    : {})}
                  className={`flex-1 rounded-xl px-4 py-3 text-left text-base font-bold uppercase tracking-[0.12em] sm:flex-none sm:min-w-[15rem] ${HUD_CASHOUT ? 'bg-vitae-yellow text-black shadow-[0_0_24px_rgba(255,255,0,0.35)] transition hover:brightness-110 disabled:opacity-40' : 'border border-vitae-yellow/40 bg-black/40 text-vitae-yellow'}`}
                >
                  {HUD_CASHOUT
                    ? `$ Cash out ${h.side === 'yes' ? 'UP' : 'DOWN'} ×${h.count}`
                    : `${h.side === 'yes' ? 'UP' : 'DOWN'} ×${h.count} if sold`}
                  <span className="mt-1 block text-xs font-semibold normal-case tracking-normal">
                    {h.cashCents == null
                      ? 'Now: no bid yet'
                      : `Now: ${dollars(h.cashCents)} (${signedDollars(h.cashCents - h.betCents)})`}
                  </span>
                  <span className="block text-xs font-semibold normal-case tracking-normal opacity-80">
                    {`Max if held and it wins: ${dollars(h.payoutCents)} (${signedDollars(h.payoutCents - h.betCents)})`}
                  </span>
                </Tag>
              );
            })}
          </div>
          {waiting && (
            <button
              type="button"
              onClick={() => void cancel()}
              className="rounded-lg border border-white/20 px-4 py-2.5 text-sm font-semibold text-white hover:bg-white/10"
            >
              Cancel limit
            </button>
          )}
        </div>
      )}
      <p
        role="status"
        className={`mt-2 text-xs ${note ? (note.ok ? 'text-vitae-green' : 'text-vitae-red') : 'text-white/60'}`}
      >
        {note?.text ??
          (!HUD_BUYS
            ? 'Buying from the HUD is off. Cash out sells what the bot holds on this window.'
            : closed
              ? 'Waiting for the next window.'
              : limit == null
                ? 'Real money. One tap sends it at the current ask.'
                : `Real money. One tap waits for ${limit}c or less this window, then buys at it.`)}
      </p>
    </div>
  );
}
