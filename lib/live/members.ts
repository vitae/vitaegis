import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

export const MEMBER_PRICE_CENTS = 1999;
export const MESSAGE_PRICE_CENTS = 500;

export async function isMember(admin: SupabaseClient, userId: string | null): Promise<boolean> {
  if (!userId) return false;
  const { data } = await admin
    .from('live_members')
    .select('status, current_period_end')
    .eq('user_id', userId)
    .maybeSingle();
  if (!data || !['active', 'trialing'].includes(data.status)) return false;
  return !data.current_period_end || Date.parse(data.current_period_end) > Date.now();
}
