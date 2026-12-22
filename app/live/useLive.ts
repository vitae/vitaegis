'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabaseBrowser } from '@/lib/supabase-browser';

export interface Me {
  member: boolean;
  msgCredits: number;
  signedIn: boolean;
  email: string | null;
  profile: { display_name: string; role: string; supporter_cents: number } | null;
  badge: string | null;
  owner: boolean;
  mod: boolean;
  credits: number;
  tips: { enabled: boolean; testMode: boolean };
}

export async function api<T = Record<string, unknown>>(
  path: string,
  init: RequestInit & { json?: unknown } = {},
  adminKey?: string,
): Promise<{ ok: boolean; status: number; data: T & { error?: string } }> {
  const sb = supabaseBrowser();
  const token = (await sb?.auth.getSession())?.data.session?.access_token;
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (adminKey) headers['x-admin-key'] = adminKey;
  if (init.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(path, {
    ...init,
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    cache: 'no-store',
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { ok: res.ok, status: res.status, data };
}

export function useMe(adminKey?: string) {
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    const r = await api<Me>('/api/live/profile', {}, adminKey);
    if (r.ok) setMe(r.data);
    setReady(true);
  }, [adminKey]);

  useEffect(() => {
    const sb = supabaseBrowser();
    if (!sb) {
      setReady(true);
      return;
    }
    sb.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = sb.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, session?.access_token]);

  return { me, session, ready, refresh, configured: !!supabaseBrowser() };
}

export const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
