'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabaseBrowser } from '@/lib/supabase-browser';
import { expandCommand } from '@/lib/live/core';
import { EMOJI_QUICK, ICON_NAMES, Icon, nameColor, renderBody } from './icons';
import { api, type Me } from './useLive';
import styles from './live.module.css';

export interface Msg {
  id: number;
  display_name: string;
  badge: string | null;
  body: string;
  reply_to: number | null;
  deleted: boolean;
  created_at: string;
}

const KEEP = 150;

function merge(list: Msg[], incoming: Msg[]): Msg[] {
  const byId = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-KEEP);
}

function GuestName({ onDone }: { onDone: (n: string) => void }) {
  const [v, setV] = useState('');
  const ok = /^[A-Za-z0-9_]{3,20}$/.test(v);
  const go = () => {
    if (!ok) return;
    localStorage.setItem('live_guest', v);
    onDone(v);
  };
  return (
    <div className={styles.row}>
      <input
        className={styles.input}
        value={v}
        maxLength={20}
        placeholder="pick a name to chat"
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && go()}
      />
      <button
        type="button"
        className={`${styles.btn} ${styles.btnSolid}`}
        disabled={!ok}
        onClick={go}
      >
        join
      </button>
    </div>
  );
}

export default function Chat({ me, onProfile }: { me: Me | null; onProfile: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [slow, setSlow] = useState(0);
  const [botPaused, setBotPaused] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [guestName, setGuestName] = useState('');
  useEffect(() => {
    setGuestName(localStorage.getItem('live_guest') ?? '');
  }, []);
  const myName = me?.profile?.display_name ?? (guestName || null);

  const load = useCallback(async () => {
    const r = await api<{
      messages: Msg[];
      settings: { slow_mode_s: number; bot_paused: boolean } | null;
    }>('/api/live/chat');
    if (r.ok) {
      setMsgs((cur) => merge(cur, r.data.messages));
      setSlow(r.data.settings?.slow_mode_s ?? 0);
      setBotPaused(r.data.settings?.bot_paused ?? false);
    }
  }, []);

  useEffect(() => {
    void load();
    const sb = supabaseBrowser();
    if (!sb) return;
    const ch = sb
      .channel('live-chat')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'live_messages' }, (p) => {
        const row = p.new as Msg;
        if (row?.id) setMsgs((cur) => merge(cur, [row]));
      })
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'live_settings' },
        (p) => {
          const s = p.new as { slow_mode_s: number; bot_paused: boolean };
          setSlow(s.slow_mode_s);
          setBotPaused(s.bot_paused);
        },
      )
      .subscribe();
    const poll = setInterval(load, 45_000);
    return () => {
      clearInterval(poll);
      void sb.removeChannel(ch);
    };
  }, [load]);

  useEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const send = async () => {
    const body = expandCommand(text.trim());
    if (!body) return;
    setErr(null);
    const r = await api<{ message?: Msg }>('/api/live/chat', {
      method: 'POST',
      json: { body, replyTo: replyTo?.id ?? null, guest: me?.profile ? undefined : guestName },
    });
    if (r.ok) {
      setText('');
      setReplyTo(null);
      if (r.data.message) setMsgs((cur) => merge(cur, [r.data.message!]));
    } else {
      setErr(r.data.error ?? 'Could not send');
    }
  };

  const mod = async (action: string, extra: Record<string, unknown>) => {
    const r = await api('/api/live/mod', { method: 'POST', json: { action, ...extra } });
    if (!r.ok) setErr(r.data.error ?? 'Failed');
  };

  const byId = new Map(msgs.map((m) => [m.id, m]));

  return (
    <div data-g="chat" className={`glass-panel ${styles.panel} ${styles.chat}`}>
      <div className={styles.panelHead}>
        chat
        {slow > 0 && <span className={`${styles.chip} ${styles.chipWarn}`}>slow {slow}s</span>}
        {botPaused && <span className={styles.chip}>bot paused</span>}
      </div>
      <div
        className={styles.log}
        ref={logRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {msgs.length === 0 && <div className={styles.note}>No messages yet. Say something.</div>}
        {msgs.map((m) => {
          const parent = m.reply_to ? byId.get(m.reply_to) : undefined;
          const mentioned = !!myName && !m.deleted && new RegExp(`@${myName}\\b`, 'i').test(m.body);
          return (
            <div
              key={m.id}
              className={`${styles.msg} ${mentioned ? styles.msgMention : ''} ${m.badge === 'BOT' ? styles.msgBot : ''} ${m.badge === 'OWNER' ? styles.msgOwner : ''}`}
            >
              {parent && !parent.deleted && (
                <div className={styles.reply}>
                  ↳ {parent.display_name}: {parent.body}
                </div>
              )}
              {m.badge && (
                <span className={`${styles.badge} ${styles[`badge_${m.badge}`]}`}>{m.badge}</span>
              )}
              <span
                className={styles.name}
                style={{ color: m.badge === 'OWNER' ? '#00ff00' : nameColor(m.display_name) }}
              >
                {m.display_name}
              </span>
              {m.deleted ? (
                <span className={styles.removed}>message removed</span>
              ) : m.body.startsWith('/me ') ? (
                <em>{renderBody(m.body.slice(4), myName)}</em>
              ) : (
                renderBody(m.body, myName)
              )}
              {!m.deleted && me?.profile && (
                <span className={styles.actions}>
                  <button type="button" className={styles.tiny} onClick={() => setReplyTo(m)}>
                    reply
                  </button>
                  {me.mod && (
                    <>
                      <button
                        type="button"
                        className={styles.tiny}
                        onClick={() => mod('delete', { id: m.id })}
                      >
                        del
                      </button>
                      {m.badge !== 'BOT' && me.owner && (
                        <button
                          type="button"
                          className={styles.tiny}
                          onClick={() =>
                            confirm(
                              `Ban ${m.display_name}'s IP for 24h? Shared networks can catch other people.`,
                            ) && mod('ipban', { id: m.id, hours: 24 })
                          }
                        >
                          ip ban
                        </button>
                      )}
                      {m.badge !== 'BOT' && (
                        <>
                          <button
                            type="button"
                            className={styles.tiny}
                            onClick={() => mod('timeout', { name: m.display_name, minutes: 10 })}
                          >
                            10m
                          </button>
                          <button
                            type="button"
                            className={styles.tiny}
                            onClick={() =>
                              confirm(`Ban ${m.display_name}?`) &&
                              mod('ban', { name: m.display_name })
                            }
                          >
                            ban
                          </button>
                        </>
                      )}
                    </>
                  )}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className={styles.composer}>
        {!me?.profile && !guestName ? (
          <GuestName onDone={setGuestName} />
        ) : (
          <>
            {replyTo && (
              <div className={styles.note}>
                replying to {replyTo.display_name}{' '}
                <button type="button" className={styles.tiny} onClick={() => setReplyTo(null)}>
                  x
                </button>
              </div>
            )}
            {picker && (
              <div className={styles.picker}>
                {ICON_NAMES.map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={styles.pickBtn}
                    title={n}
                    onClick={() => setText((t) => `${t}:${n}: `)}
                  >
                    <Icon name={n} />
                  </button>
                ))}
                {EMOJI_QUICK.map((e) => (
                  <button
                    key={e}
                    type="button"
                    className={styles.pickBtn}
                    style={e === '₿' ? { color: '#ff8000' } : undefined}
                    onClick={() => setText((t) => t + e)}
                  >
                    {e}
                  </button>
                ))}
              </div>
            )}
            <div className={styles.row}>
              <button
                type="button"
                className={styles.btn}
                aria-label="reactions"
                onClick={() => setPicker((p) => !p)}
              >
                ⚡
              </button>
              <input
                className={styles.input}
                value={text}
                maxLength={300}
                placeholder={`chat as ${myName}  ·  @bot to ask the AI`}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && send()}
              />
              <button type="button" className={`${styles.btn} ${styles.btnSolid}`} onClick={send}>
                send
              </button>
            </div>
          </>
        )}
        {err && <div className={styles.err}>{err}</div>}
      </div>
    </div>
  );
}
