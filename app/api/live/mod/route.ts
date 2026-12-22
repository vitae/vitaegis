import { NextRequest } from 'next/server';
import { actorFor, db, fail, notConfigured, ok } from '@/lib/live/server';

export const dynamic = 'force-dynamic';

type Body = {
  action?: string;
  id?: number;
  name?: string;
  minutes?: number;
  seconds?: number;
  role?: string;
  hours?: number;
  hash?: string;
};

/**
 * Moderation. Mods (a profile with role "mod") and the owner (admin key or LIVE_OWNER_EMAILS) can
 * delete, time out, ban, unban, set slow mode and control the AI bot; only the owner assigns roles.
 */
export async function POST(req: NextRequest) {
  const admin = db();
  if (!admin) return notConfigured();
  const actor = await actorFor(req, admin);
  if (!actor.mod) return fail('Moderators only', 403);
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b?.action) return fail('Missing action');

  const touchSettings = async (patch: Record<string, unknown>) => {
    const { error } = await admin
      .from('live_settings')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', 1);
    return error ? fail('Could not save', 500) : ok();
  };

  switch (b.action) {
    case 'delete': {
      if (!Number.isInteger(b.id)) return fail('Missing message id');
      const { error } = await admin
        .from('live_messages')
        .update({ deleted: true, body: '[removed]' })
        .eq('id', b.id!);
      return error ? fail('Could not delete', 500) : ok();
    }
    case 'timeout':
    case 'ban':
    case 'unban':
    case 'role': {
      if (typeof b.name !== 'string') return fail('Missing name');
      const { data: target } = await admin
        .from('live_profiles')
        .select('user_id, role')
        .eq('display_name', b.name)
        .maybeSingle();
      if (!target) return fail('No such user', 404);
      if (b.action === 'role') {
        if (!actor.owner) return fail('Only the owner assigns roles', 403);
        if (!['user', 'vip', 'mod'].includes(b.role ?? '')) return fail('Bad role');
        const { error } = await admin
          .from('live_profiles')
          .update({ role: b.role })
          .eq('user_id', target.user_id);
        return error ? fail('Could not save', 500) : ok();
      }
      if (target.user_id === actor.userId) return fail('Not yourself');
      if (target.role === 'mod' && !actor.owner) return fail('Only the owner moderates mods', 403);
      if (b.action === 'unban') {
        await admin.from('live_bans').delete().eq('user_id', target.user_id);
        return ok();
      }
      let until: string | null = null;
      if (b.action === 'timeout') {
        const minutes = Number.isFinite(b.minutes)
          ? Math.min(Math.max(Math.floor(b.minutes!), 1), 7 * 24 * 60)
          : 10;
        until = new Date(Date.now() + minutes * 60_000).toISOString();
      }
      const { error } = await admin
        .from('live_bans')
        .upsert({ user_id: target.user_id, until, reason: b.action }, { onConflict: 'user_id' });
      if (error) return fail('Could not save', 500);
      if (b.action === 'ban') {
        await admin
          .from('live_messages')
          .update({ deleted: true, body: '[removed]' })
          .eq('user_id', target.user_id);
      }
      return ok();
    }
    case 'ipban': {
      if (!actor.owner) return fail('Only the owner bans by IP', 403);
      let hash: string | null = null;
      if (Number.isInteger(b.id)) {
        const { data } = await admin
          .from('live_messages')
          .select('ip_hash')
          .eq('id', b.id!)
          .maybeSingle();
        hash = data?.ip_hash ?? null;
      } else if (typeof b.name === 'string') {
        const { data } = await admin
          .from('live_profiles')
          .select('last_ip_hash')
          .eq('display_name', b.name)
          .maybeSingle();
        hash = data?.last_ip_hash ?? null;
      }
      if (!hash) return fail('No IP on record for that user (is LIVE_IP_SALT set?)', 404);
      const hours = Number.isFinite(b.hours)
        ? Math.min(Math.max(Math.floor(b.hours!), 0), 24 * 365)
        : 24;
      const until = hours > 0 ? new Date(Date.now() + hours * 3600_000).toISOString() : null;
      const { error } = await admin
        .from('live_ip_bans')
        .upsert({ ip_hash: hash, until, reason: 'owner' }, { onConflict: 'ip_hash' });
      if (error) return fail('Could not save', 500);
      await admin
        .from('live_messages')
        .update({ deleted: true, body: '[removed]' })
        .eq('ip_hash', hash);
      return ok();
    }
    case 'ipunban': {
      if (!actor.owner) return fail('Only the owner lifts IP bans', 403);
      if (typeof b.hash !== 'string' || !/^[0-9a-f]{8,32}$/.test(b.hash)) return fail('Bad hash');
      const { error } = await admin.from('live_ip_bans').delete().like('ip_hash', `${b.hash}%`);
      return error ? fail('Could not save', 500) : ok();
    }
    case 'slow': {
      const s = Number.isFinite(b.seconds) ? Math.min(Math.max(Math.floor(b.seconds!), 0), 300) : 0;
      return touchSettings({ slow_mode_s: s });
    }
    case 'bot_pause':
      return touchSettings({ bot_paused: true });
    case 'bot_resume':
      return touchSettings({ bot_paused: false });
    case 'bot_clear':
      return touchSettings({ bot_clear_at: new Date().toISOString() });
    default:
      return fail('Unknown action');
  }
}
