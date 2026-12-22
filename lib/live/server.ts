import 'server-only';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createHmac } from 'node:crypto';
import { adminAuthed, secretsMatch } from '@/lib/admin-auth';
import { requestUser } from '@/lib/keycrate/access-server';
import { supabaseAdmin } from '@/lib/supabase';
import { badgeFor, ownerEmails, type Badge } from './core';

export interface Profile {
  user_id: string;
  display_name: string;
  role: 'user' | 'vip' | 'mod';
  supporter_cents: number;
}

export interface Actor {
  userId: string | null;
  email: string | null;
  profile: Profile | null;
  owner: boolean;
  mod: boolean;
  badge: Badge | null;
}

export const noStore = { 'Cache-Control': 'no-store' };

export const fail = (error: string, status = 400, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ error, ...extra }, { status, headers: noStore });

export const ok = (body: Record<string, unknown> = {}) =>
  NextResponse.json({ ok: true, ...body }, { headers: noStore });

export function db(): SupabaseClient | null {
  return supabaseAdmin();
}

export const notConfigured = () => fail('The live hub is not set up yet', 503);

/** Who is calling: the admin key (owner), or a signed-in Supabase user with their chat profile. */
export async function actorFor(req: NextRequest, admin: SupabaseClient): Promise<Actor> {
  const viaKey = adminAuthed(req);
  const user = await requestUser(req).catch(() => null);
  const email = user?.email?.toLowerCase() ?? null;
  let profile: Profile | null = null;
  if (user) {
    const { data } = await admin
      .from('live_profiles')
      .select('user_id, display_name, role, supporter_cents')
      .eq('user_id', user.id)
      .maybeSingle();
    profile = (data as Profile | null) ?? null;
  }
  const owner = viaKey || (email !== null && ownerEmails().has(email));
  const mod = owner || profile?.role === 'mod';
  return {
    userId: user?.id ?? null,
    email,
    profile,
    owner,
    mod,
    badge: profile
      ? badgeFor(profile.role, profile.supporter_cents, owner)
      : owner
        ? 'OWNER'
        : null,
  };
}

export function botAuthed(req: Request): boolean {
  return (
    secretsMatch(req.headers.get('authorization'), `Bearer ${process.env.LIVE_BOT_TOKEN ?? ''}`) &&
    !!process.env.LIVE_BOT_TOKEN
  );
}

export const BOT_NAME = 'VITAEGIS_BOT';

export function stripeTestMode(): boolean {
  return (process.env.STRIPE_SECRET_KEY ?? '').startsWith('sk_test_');
}

/** Salted hash of the caller's IP, or null when LIVE_IP_SALT is unset (IP bans are then off). Raw IPs are never stored. */
export function ipHashOf(ip: string | null): string | null {
  const salt = process.env.LIVE_IP_SALT;
  if (!ip || !salt) return null;
  return createHmac('sha256', salt).update(ip).digest('hex').slice(0, 32);
}

/** Stable per-connection key for guests (who have no account), so rate limits and IP bans still bite. */
export function guestKey(ip: string | null): string | null {
  if (!ip) return null;
  return createHmac('sha256', process.env.LIVE_IP_SALT || 'vitaegis-live-guest')
    .update(ip)
    .digest('hex')
    .slice(0, 32);
}
