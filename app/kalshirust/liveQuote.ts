'use client';

// The bot's pushed quote, several a second, kept outside React state so that a push re-renders the
// live chart and not the whole HUD.

import { useEffect, useSyncExternalStore } from 'react';
import { supabaseBrowser } from '@/lib/supabase-browser';
import { LIVE_TOPIC, WATCH_TOPIC, type KalshirustEvent } from '@/lib/kalshirust';
import { recordLatency } from '@/lib/latency-probe';

export interface LiveQuote {
  quote: KalshirustEvent;
  /** When the browser received it. */
  at: number;
}

/** How often a visible page tells the bot someone is watching. */
const WATCH_MS = 10_000;

let current: LiveQuote | null = null;
let joined = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const liveQuote = () => current;
export const useLiveQuote = () =>
  useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
/** Whether the bot's Realtime channel is joined. */
export const useLiveJoined = () =>
  useSyncExternalStore(
    subscribe,
    () => joined,
    () => false,
  );

function push(quote: KalshirustEvent) {
  const stamp = Date.parse(quote.created_at);
  if (!Number.isFinite(stamp)) return;
  recordLatency('quote', Date.now() - stamp);
  if (current && stamp <= Date.parse(current.quote.created_at)) return;
  current = { quote, at: Date.now() };
  emit();
}

/** Joins the bot's channel and, while the page is visible, asks it for the fast quote rate. */
export function useLiveChannel(onRefresh: () => void) {
  useEffect(() => {
    const sb = supabaseBrowser();
    if (!sb) return;
    let watching = false;
    const channel = sb
      .channel(LIVE_TOPIC)
      .on('broadcast', { event: 'status' }, ({ payload }) => push(payload as KalshirustEvent))
      .on('broadcast', { event: 'refresh' }, onRefresh)
      .subscribe((state) => {
        joined = state === 'SUBSCRIBED';
        emit();
      });
    const watch = sb.channel(WATCH_TOPIC);
    const ping = () => {
      if (watching && document.visibilityState === 'visible') {
        void watch.send({ type: 'broadcast', event: 'watching', payload: {} });
      }
    };
    watch.subscribe((state) => {
      watching = state === 'SUBSCRIBED';
      ping();
    });
    const timer = window.setInterval(ping, WATCH_MS);
    document.addEventListener('visibilitychange', ping);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', ping);
      joined = false;
      void sb.removeChannel(channel);
      void sb.removeChannel(watch);
    };
  }, [onRefresh]);
}
