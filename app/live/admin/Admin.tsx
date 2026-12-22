'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { SignIn } from '../Auth';
import { useLiveState } from '../Panels';
import { api, useMe } from '../useLive';
import styles from '../live.module.css';

interface Relay {
  name: string;
  label: string;
  enabled: boolean;
  reason: string | null;
  state: string;
  restarts: number;
  lastError: string | null;
}
interface Status {
  configured: boolean;
  reachable?: boolean;
  ingest?: { online: boolean; bitrateKbps: number; viewers: number; since: string | null };
  relays?: Relay[];
  error?: string;
}

const KEY = 'vitaegis-live-admin-key';

export default function Admin() {
  const [adminKey, setAdminKey] = useState('');
  const [draft, setDraft] = useState('');
  const { me, ready } = useMe(adminKey || undefined);
  const { state, reload } = useLiveState();
  const [status, setStatus] = useState<Status | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [opts, setOpts] = useState([
    { label: '', emoji: '🔥' },
    { label: '', emoji: '🚀' },
  ]);
  const [free, setFree] = useState(1);
  const [slow, setSlow] = useState(0);
  const [who, setWho] = useState('');
  const [ipBans, setIpBans] = useState<{
    enabled: boolean;
    bans: { id: string; until: string | null; reason: string | null }[];
  } | null>(null);
  const [role, setRole] = useState('mod');

  useEffect(() => {
    setAdminKey(sessionStorage.getItem(KEY) ?? '');
  }, []);

  const call = useCallback(
    async (path: string, json: unknown) => {
      const r = await api(path, { method: 'POST', json }, adminKey || undefined);
      setNote(r.ok ? 'done' : (r.data.error ?? 'failed'));
      reload();
      return r;
    },
    [adminKey, reload],
  );

  const loadStatus = useCallback(async () => {
    const r = await api<Status>('/api/live/admin/status', {}, adminKey || undefined);
    if (r.ok) setStatus(r.data);
  }, [adminKey]);

  const loadIpBans = useCallback(async () => {
    const r = await api<{
      enabled: boolean;
      bans: { id: string; until: string | null; reason: string | null }[];
    }>('/api/live/admin/ipbans', {}, adminKey || undefined);
    if (r.ok) setIpBans(r.data);
  }, [adminKey]);

  useEffect(() => {
    if (!me?.owner) return;
    void loadIpBans();
    void loadStatus();
    const t = setInterval(loadStatus, 5000);
    return () => clearInterval(t);
  }, [me?.owner, loadStatus, loadIpBans]);

  if (!ready) return <main className={styles.root} />;

  if (!me?.owner) {
    return (
      <main className={styles.root}>
        <div className={styles.top}>
          <Link href="/live" className={styles.brand}>
            VITAEGIS<b>/LIVE</b>
          </Link>
          <span className={styles.chip}>admin</span>
        </div>
        <div className={styles.panel} style={{ maxWidth: 460, margin: '0 auto' }}>
          <div className={styles.panelHead}>owner sign-in</div>
          <div className={styles.panelBody}>
            <div className={styles.stack}>
              <input
                className={styles.input}
                type="password"
                placeholder="admin key"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <button
                type="button"
                className={styles.btn}
                onClick={() => {
                  sessionStorage.setItem(KEY, draft);
                  setAdminKey(draft);
                }}
              >
                use key
              </button>
              <div className={styles.note}>
                or sign in with an account listed in LIVE_OWNER_EMAILS:
              </div>
              <SignIn />
            </div>
          </div>
        </div>
      </main>
    );
  }

  const ing = status?.ingest;
  return (
    <main className={styles.root}>
      <div className={styles.top}>
        <Link href="/live" className={styles.brand}>
          VITAEGIS<b>/LIVE</b>
        </Link>
        <span className={styles.chip}>admin</span>
        <span className={styles.spacer} />
        {note && <span className={styles.chip}>{note}</span>}
      </div>
      <div
        className={styles.grid}
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))' }}
      >
        <div className={styles.panel}>
          <div className={styles.panelHead}>ingest + relays</div>
          <div className={styles.panelBody}>
            {!status?.configured && (
              <div className={styles.note}>
                Set STREAM_STATUS_URL and STREAM_STATUS_TOKEN on the site.
              </div>
            )}
            {status?.configured && !status.reachable && (
              <div className={styles.err}>Stream server unreachable.</div>
            )}
            {ing && (
              <div className={styles.stack}>
                <div>
                  <span className={`${styles.dot} ${ing.online ? styles.dotOn : ''}`} />
                  {ing.online ? 'ingest online' : 'ingest offline'} · {ing.bitrateKbps} kbps ·{' '}
                  {ing.viewers} viewers (approx.)
                </div>
                <table className={styles.table}>
                  <tbody>
                    {status?.relays?.map((r) => (
                      <tr key={r.name}>
                        <td>
                          <span
                            className={`${styles.dot} ${r.state === 'live' ? styles.dotOn : r.state === 'error' ? styles.dotErr : ''}`}
                          />
                          {r.label}
                        </td>
                        <td>{r.enabled ? r.state : (r.reason ?? 'off')}</td>
                        <td className={styles.note}>
                          {r.restarts ? `${r.restarts} restarts` : ''} {r.lastError ?? ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className={styles.panel}>
          <div className={styles.panelHead}>ai bot + chat</div>
          <div className={styles.panelBody}>
            <div className={styles.stack}>
              <div>
                bot is{' '}
                <span
                  className={`${styles.chip} ${state?.settings?.bot_paused ? styles.chipWarn : styles.chipOn}`}
                >
                  {state?.settings?.bot_paused ? 'paused' : 'running'}
                </span>
              </div>
              <div className={styles.row}>
                <button
                  type="button"
                  className={styles.btn}
                  onClick={() =>
                    call('/api/live/mod', {
                      action: state?.settings?.bot_paused ? 'bot_resume' : 'bot_pause',
                    })
                  }
                >
                  {state?.settings?.bot_paused ? 'resume bot' : 'pause bot'}
                </button>
                <button
                  type="button"
                  className={styles.btn}
                  onClick={() => call('/api/live/mod', { action: 'bot_clear' })}
                >
                  clear bot queue
                </button>
              </div>
              <div className={styles.row}>
                <input
                  className={styles.input}
                  type="number"
                  min={0}
                  max={300}
                  value={slow}
                  onChange={(e) => setSlow(Number(e.target.value))}
                />
                <button
                  type="button"
                  className={styles.btn}
                  onClick={() => call('/api/live/mod', { action: 'slow', seconds: slow })}
                >
                  set slow mode (s)
                </button>
              </div>
              <div className={styles.row}>
                <input
                  className={styles.input}
                  placeholder="exact display name"
                  value={who}
                  onChange={(e) => setWho(e.target.value)}
                />
              </div>
              <div className={styles.row}>
                <button
                  type="button"
                  className={styles.btn}
                  onClick={() => call('/api/live/mod', { action: 'unban', name: who })}
                >
                  unban
                </button>
                <select
                  className={styles.input}
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  style={{ width: 90 }}
                >
                  <option value="mod">mod</option>
                  <option value="vip">vip</option>
                  <option value="user">user</option>
                </select>
                <button
                  type="button"
                  className={styles.btn}
                  onClick={() => call('/api/live/mod', { action: 'role', name: who, role })}
                >
                  set role
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className={styles.panel}>
          <div className={styles.panelHead}>ip bans</div>
          <div className={styles.panelBody}>
            <div className={styles.stack}>
              {ipBans && !ipBans.enabled && (
                <div className={styles.err}>Set LIVE_IP_SALT on the site to turn IP bans on.</div>
              )}
              <div className={styles.note}>
                Ban from a chat message (hover it, then &quot;ip ban&quot;) or by name below. Only a
                salted hash of the address is stored. Shared networks can catch innocent people, so
                bans default to 24 hours.
              </div>
              <div className={styles.row}>
                <input
                  className={styles.input}
                  placeholder="exact display name"
                  value={who}
                  onChange={(e) => setWho(e.target.value)}
                />
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDanger}`}
                  onClick={async () => {
                    await call('/api/live/mod', { action: 'ipban', name: who, hours: 24 });
                    void loadIpBans();
                  }}
                >
                  ip ban 24h
                </button>
              </div>
              <table className={styles.table}>
                <tbody>
                  {ipBans?.bans.map((b) => (
                    <tr key={b.id}>
                      <td>{b.id}</td>
                      <td className={styles.note}>
                        {b.until ? `until ${new Date(b.until).toLocaleString()}` : 'permanent'}{' '}
                        {b.reason ?? ''}
                      </td>
                      <td>
                        <button
                          type="button"
                          className={styles.tiny}
                          onClick={async () => {
                            await call('/api/live/mod', { action: 'ipunban', hash: b.id });
                            void loadIpBans();
                          }}
                        >
                          lift
                        </button>
                      </td>
                    </tr>
                  ))}
                  {ipBans && ipBans.bans.length === 0 && (
                    <tr>
                      <td className={styles.note}>No active IP bans.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className={styles.panel}>
          <div className={styles.panelHead}>new poll</div>
          <div className={styles.panelBody}>
            <div className={styles.stack}>
              <input
                className={styles.input}
                placeholder="question"
                maxLength={140}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
              {opts.map((o, i) => (
                <div className={styles.row} key={i}>
                  <input
                    className={styles.input}
                    style={{ width: 70 }}
                    value={o.emoji}
                    onChange={(e) =>
                      setOpts(opts.map((x, j) => (j === i ? { ...x, emoji: e.target.value } : x)))
                    }
                  />
                  <input
                    className={styles.input}
                    placeholder={`option ${i + 1}`}
                    value={o.label}
                    onChange={(e) =>
                      setOpts(opts.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))
                    }
                  />
                </div>
              ))}
              <div className={styles.row}>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={opts.length >= 6}
                  onClick={() => setOpts([...opts, { label: '', emoji: '⚡' }])}
                >
                  + option
                </button>
                <label className={styles.note}>
                  free votes each{' '}
                  <input
                    className={styles.input}
                    style={{ width: 60, display: 'inline-block' }}
                    type="number"
                    min={0}
                    max={20}
                    value={free}
                    onChange={(e) => setFree(Number(e.target.value))}
                  />
                </label>
              </div>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnSolid}`}
                onClick={() =>
                  call('/api/live/polls', {
                    action: 'create',
                    question,
                    options: opts,
                    freeVotes: free,
                  })
                }
              >
                start poll
              </button>
              {state?.poll?.status === 'open' && (
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDanger}`}
                  onClick={() =>
                    call('/api/live/polls', { action: 'close', pollId: state.poll!.id })
                  }
                >
                  close current poll
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
