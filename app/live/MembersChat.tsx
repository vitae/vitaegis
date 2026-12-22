'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon, nameColor, renderBody } from './icons';
import { api, type Me } from './useLive';
import styles from './live.module.css';

interface Msg {
  id: number;
  display_name: string;
  badge: string | null;
  body: string;
}

export default function MembersChat({ me }: { me: Me | null }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const last = useRef(0);
  const logRef = useRef<HTMLDivElement>(null);
  const open = !!me?.member;

  const poll = useCallback(async () => {
    const r = await api<{ messages?: Msg[] }>(`/api/live/members/chat?after=${last.current}`);
    const fresh = r.ok ? (r.data.messages ?? []) : [];
    if (!fresh.length) return;
    last.current = fresh[fresh.length - 1].id;
    setMsgs((cur) => [...cur, ...fresh].slice(-150));
  }, []);

  useEffect(() => {
    if (!open) return;
    void poll();
    const id = setInterval(() => void poll(), 3000);
    return () => clearInterval(id);
  }, [open, poll]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setErr(null);
    const r = await api('/api/live/members/chat', { method: 'POST', json: { body } });
    if (r.ok) {
      setText('');
      void poll();
    } else setErr(r.data.error ?? 'Could not send');
  };

  return (
    <div data-g="support" className={`glass-panel ${styles.panel}`}>
      <div className={styles.panelHead}>
        <Icon name="diamond" /> members chat
      </div>
      <div className={styles.panelBody}>
        {!open ? (
          <span className={styles.note}>
            Subscribe for $19.99/month to unlock the private chat.
          </span>
        ) : (
          <div className={styles.stack}>
            <div ref={logRef} style={{ maxHeight: 220, overflowY: 'auto' }}>
              {msgs.map((m) => (
                <div key={m.id} className={m.badge === 'OWNER' ? styles.msgOwner : undefined}>
                  <span
                    className={styles.name}
                    style={{ color: m.badge === 'OWNER' ? '#00ff00' : nameColor(m.display_name) }}
                  >
                    {m.display_name}
                  </span>{' '}
                  {renderBody(m.body, me?.profile?.display_name)}
                </div>
              ))}
              {!msgs.length && <span className={styles.note}>Members only. Say hi.</span>}
            </div>
            <input
              className={styles.input}
              maxLength={300}
              placeholder="message the members"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void send()}
            />
            {err && <div className={styles.err}>{err}</div>}
          </div>
        )}
      </div>
    </div>
  );
}
