'use client';

import { useState } from 'react';
import { supabaseBrowser } from '@/lib/supabase-browser';
import { api } from './useLive';
import styles from './live.module.css';

export function SignIn() {
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const sb = supabaseBrowser();
  if (!sb) return <p className={styles.note}>Sign-in is not configured yet.</p>;
  const redirectTo =
    typeof window === 'undefined'
      ? undefined
      : `${window.location.origin}${window.location.pathname}`;

  return (
    <div className={styles.stack}>
      <div className={styles.row}>
        <button
          type="button"
          className={styles.btn}
          onClick={() => sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } })}
        >
          Google
        </button>
        <button
          type="button"
          className={styles.btn}
          onClick={() => sb.auth.signInWithOAuth({ provider: 'discord', options: { redirectTo } })}
        >
          Discord
        </button>
      </div>
      <form
        className={styles.row}
        onSubmit={async (e) => {
          e.preventDefault();
          const { error } = await sb.auth.signInWithOtp({
            email,
            options: { emailRedirectTo: redirectTo },
          });
          setMsg(error ? error.message : 'Check your email for the sign-in link.');
        }}
      >
        <input
          className={styles.input}
          type="email"
          required
          placeholder="email for a magic link"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <button className={styles.btn} type="submit">
          Send
        </button>
      </form>
      {msg && <div className={styles.note}>{msg}</div>}
    </div>
  );
}

export function PickName({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className={styles.stack}
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await api('/api/live/profile', { method: 'POST', json: { displayName: name } });
        if (r.ok) onDone();
        else setErr(r.data.error ?? 'Could not save');
      }}
    >
      <div className={styles.note}>
        Pick your chat name (3 to 20 letters, digits, underscore). It cannot be changed.
      </div>
      <div className={styles.row}>
        <input
          className={styles.input}
          value={name}
          maxLength={20}
          onChange={(e) => setName(e.target.value)}
          placeholder="display_name"
        />
        <button className={`${styles.btn} ${styles.btnSolid}`} type="submit">
          Join
        </button>
      </div>
      {err && <div className={styles.err}>{err}</div>}
    </form>
  );
}
