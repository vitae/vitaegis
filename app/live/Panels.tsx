'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabaseBrowser } from '@/lib/supabase-browser';
import { hypeState, pct, tipTier } from '@/lib/live/core';
import { LIGHTNING_ADDRESS, ONCHAIN_ADDRESS } from '@/lib/donate';
import { Icon } from './icons';
import { api, dollars, type Me } from './useLive';
import PayModal from './PayModal';
import styles from './live.module.css';

export interface PollOption {
  id: string;
  label: string;
  emoji: string;
  votes: number;
}
export interface LiveState {
  poll: {
    id: string;
    question: string;
    status: string;
    free_votes_per_user: number;
    freeUsed: number;
    options: PollOption[];
  } | null;
  tips: {
    id: number;
    display_name: string;
    amount_cents: number;
    message: string | null;
    created_at?: string;
  }[];
  leaderboard: { display_name: string; supporter_cents: number }[];
  bot: { id: number; body: string }[];
  settings: { slow_mode_s: number; bot_paused: boolean } | null;
}

/** One state read, kept fresh by Realtime events (debounced) and a slow timer. */
export function useLiveState(): {
  state: LiveState | null;
  reload: () => void;
  newTip: LiveState['tips'][number] | null;
} {
  const [state, setState] = useState<LiveState | null>(null);
  const [newTip, setNewTip] = useState<LiveState['tips'][number] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(async () => {
    const r = await api<LiveState>('/api/live/state');
    if (r.ok) setState(r.data);
  }, []);

  useEffect(() => {
    void reload();
    const sb = supabaseBrowser();
    const debounced = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(reload, 400);
    };
    const ch = sb
      ?.channel('live-state')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'live_poll_options' },
        debounced,
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'live_polls' }, debounced)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'live_tips' }, (p) => {
        const t = p.new as LiveState['tips'][number];
        setNewTip(t);
        setTimeout(() => setNewTip((cur) => (cur?.id === t.id ? null : cur)), 9000);
        debounced();
      })
      .subscribe();
    const slow = setInterval(reload, 60_000);
    return () => {
      clearInterval(slow);
      if (timer.current) clearTimeout(timer.current);
      if (ch && sb) void sb.removeChannel(ch);
    };
  }, [reload]);

  return { state, reload, newTip };
}

export function TipAlert({ tip }: { tip: LiveState['tips'][number] | null }) {
  if (!tip) return null;
  return (
    <div className={styles.alert} role="status" key={tip.id}>
      <Icon name={tipTier(tip.amount_cents).icon} /> <b>{tip.display_name}</b>{' '}
      {tipTier(tip.amount_cents).name} tip{' '}
      <span className={styles.alertAmt}>{dollars(tip.amount_cents)}</span>
      {tip.message && <div className={styles.note}>“{tip.message}”</div>}
    </div>
  );
}

export function PollPanel({
  state,
  me,
  reload,
  readOnly,
}: {
  state: LiveState | null;
  me?: Me | null;
  reload?: () => void;
  readOnly?: boolean;
}) {
  const [sel, setSel] = useState<string | null>(null);
  const [power, setPower] = useState(1);
  const [err, setErr] = useState<string | null>(null);
  const poll = state?.poll;
  if (!poll) {
    return (
      <div data-g="poll" className={`glass-panel ${styles.panel}`}>
        <div className={styles.panelHead}>poll</div>
        <div className={styles.panelBody}>
          <span className={styles.note}>No poll right now.</span>
        </div>
      </div>
    );
  }
  const total = poll.options.reduce((s, o) => s + o.votes, 0);
  const open = poll.status === 'open';
  const freeLeft = Math.max(poll.free_votes_per_user - poll.freeUsed, 0);
  const credits = me?.credits ?? 0;
  const canVote = !readOnly && open && !!me?.profile;

  const vote = async (p: number) => {
    if (!sel) return setErr('Pick an option first');
    setErr(null);
    const r = await api('/api/live/vote', {
      method: 'POST',
      json: { pollId: poll.id, optionId: sel, power: p },
    });
    if (!r.ok) setErr(r.data.error ?? 'Could not vote');
    reload?.();
  };

  return (
    <div data-g="poll" className={`glass-panel ${styles.panel}`}>
      <div className={styles.panelHead}>
        poll{' '}
        <span className={`${styles.chip} ${open ? styles.chipOn : ''}`}>
          {open ? 'open' : 'closed'}
        </span>
      </div>
      <div className={styles.panelBody}>
        <div className={styles.pollQ}>{poll.question}</div>
        {poll.options.map((o) => {
          const p = pct(o.votes, total);
          return (
            <button
              key={o.id}
              type="button"
              disabled={!canVote}
              className={`${styles.opt} ${sel === o.id ? styles.optSel : ''}`}
              onClick={() => setSel(o.id)}
              style={{ cursor: canVote ? 'pointer' : 'default' }}
            >
              <span className={styles.bar} style={{ width: `${p}%` }} />
              <span className={styles.optLine}>
                <span className={styles.optEmoji}>{o.emoji}</span>
                <span>{o.label}</span>
                <span className={styles.optPct}>{p}%</span>
                <span className={styles.optVotes}>{o.votes}</span>
              </span>
            </button>
          );
        })}
        {canVote && (
          <div className={styles.stack}>
            <div className={styles.row}>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnSolid}`}
                disabled={freeLeft === 0 || !sel}
                onClick={() => vote(0)}
              >
                free vote ({freeLeft} left)
              </button>
              <button
                type="button"
                className={styles.btn}
                disabled={credits < 1 || !sel}
                onClick={() => vote(Math.min(power, credits))}
              >
                boost ×{Math.min(power, Math.max(credits, 1))}
              </button>
            </div>
            {credits > 0 && (
              <div className={styles.row}>
                <input
                  type="range"
                  min={1}
                  max={credits}
                  value={Math.min(power, credits)}
                  onChange={(e) => setPower(Number(e.target.value))}
                  style={{ flex: 1, accentColor: '#00ff66' }}
                />
                <span className={styles.note}>{credits} vote power</span>
              </div>
            )}
            {credits < 1 && <div className={styles.note}>Tips earn vote power: $1 = 1 boost.</div>}
          </div>
        )}
        {!readOnly && open && !me?.profile && <div className={styles.note}>Sign in to vote.</div>}
        {err && <div className={styles.err}>{err}</div>}
      </div>
    </div>
  );
}

export function Board({ state }: { state: LiveState | null }) {
  return (
    <div data-g="support" className={`glass-panel ${styles.panel}`}>
      <div className={styles.panelHead}>top supporters</div>
      <div className={styles.panelBody}>
        <ul className={styles.board}>
          {(state?.leaderboard ?? []).map((l, i) => (
            <li key={l.display_name}>
              <span className={styles.rank}>{i === 0 ? <Icon name="crown" /> : i + 1}</span>
              <span>{l.display_name}</span>
              <span style={{ marginLeft: 'auto', color: '#00ff66' }}>
                {dollars(l.supporter_cents)}
              </span>
            </li>
          ))}
          {!state?.leaderboard.length && <li className={styles.note}>Be the first.</li>}
        </ul>
        {!!state?.tips.length && (
          <div className={styles.note} style={{ marginTop: 8 }}>
            recent:{' '}
            {state.tips
              .slice(0, 3)
              .map(
                (t) =>
                  `${tipTier(t.amount_cents).name} ${t.display_name} ${dollars(t.amount_cents)}`,
              )
              .join(' · ')}
          </div>
        )}
      </div>
    </div>
  );
}

const PRESETS = [500, 1000, 2500, 5000];

export function TipPanel({ me }: { me: Me | null }) {
  const [cents, setCents] = useState(1000);
  const [msg, setMsg] = useState('');
  const [won, setWon] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [pay, setPay] = useState<string | null>(null);
  if (!me?.tips.enabled) return null;
  const go = async () => {
    setErr(null);
    const r = await api<{ clientSecret?: string }>('/api/live/tip', {
      method: 'POST',
      json: {
        amountCents: cents,
        message: msg,
        name,
        origin: window.location.origin,
        returnPath: window.location.pathname,
      },
    });
    if (r.ok && r.data.clientSecret) setPay(r.data.clientSecret);
    else setErr(r.data.error ?? 'Could not start checkout');
  };
  return (
    <div data-g="support" className={`glass-panel ${styles.panel}`}>
      {pay && (
        <PayModal clientSecret={pay} onClose={() => setPay(null)} onDone={() => setPay(null)} />
      )}
      <div className={styles.panelHead}>tip + boost votes</div>
      {me.tips.testMode && <span className={styles.testRibbon}>TEST MODE</span>}
      <div className={styles.panelBody}>
        {
          <div className={styles.stack}>
            <div className={styles.tipGrid}>
              {PRESETS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`${styles.btn} ${cents === c ? styles.btnSolid : ''}`}
                  onClick={() => setCents(c)}
                >
                  {dollars(c)}
                </button>
              ))}
            </div>
            {!me.profile && (
              <input
                className={styles.input}
                maxLength={20}
                placeholder="your name on the alert"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
            <input
              className={styles.input}
              maxLength={140}
              placeholder="message on the alert"
              value={msg}
              onChange={(e) => setMsg(e.target.value)}
            />
            <button type="button" className={`${styles.btn} ${styles.btnSolid}`} onClick={go}>
              tip {dollars(cents)} → +{Math.floor(cents / 100)} vote power
            </button>
            <input
              className={styles.input}
              inputMode="decimal"
              placeholder="we helped you win $…"
              value={won}
              onChange={(e) => setWon(e.target.value.replace(/[^0-9.]/g, ''))}
            />
            {Number(won) >= 10 && (
              <button
                type="button"
                className={styles.btn}
                onClick={() => setCents(Math.min(50000, Math.round(Number(won) * 10)))}
              >
                tip 10% of ${Number(won)} → {dollars(Math.min(50000, Math.round(Number(won) * 10)))}
              </button>
            )}
            <div className={styles.note}>Not financial advice.</div>
            <div className={styles.note}>
              No sign-in needed. Pay by card right here.{' '}
              {me.profile
                ? 'Vote power is credited only after Stripe confirms the payment.'
                : 'Sign in first if you want the tip to earn vote power.'}
            </div>
            {err && <div className={styles.err}>{err}</div>}
          </div>
        }
      </div>
    </div>
  );
}

const BTC = '#ff8000';

export function BtcPanel() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (v: string) => {
    void navigator.clipboard?.writeText(v);
    setCopied(v);
    setTimeout(() => setCopied(null), 1500);
  };
  return (
    <div
      data-g="chart"
      className={`glass-panel ${styles.panel} ${styles.btcPanel}`}
      style={{ borderColor: BTC }}
    >
      <div className={styles.panelHead} style={{ color: BTC }}>
        donate bitcoin
      </div>
      <div className={styles.panelBody}>
        <div className={styles.stack}>
          {[
            ['on-chain', ONCHAIN_ADDRESS],
            ['lightning', LIGHTNING_ADDRESS],
          ].map(([label, v]) => (
            <div key={label} style={{ display: 'grid', gap: 6, justifyItems: 'center' }}>
              <div className={styles.note}>{label}</div>
              <code style={{ color: BTC, wordBreak: 'break-all', fontSize: 12 }}>{v}</code>
              <button
                type="button"
                className={styles.btn}
                style={{ borderColor: BTC, color: BTC }}
                onClick={() => copy(v)}
              >
                {copied === v ? 'copied' : 'copy'}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function HypePanel({ state }: { state: LiveState | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
  const h = hypeState(state?.tips ?? [], now);
  const goal = h.next ?? h.cents;
  return (
    <div data-g="support" className={`glass-panel ${styles.panel}`}>
      <div className={styles.panelHead}>
        <Icon name="flame" /> hype {h.level > 0 ? `LV ${h.level}` : ''}
      </div>
      <div className={styles.panelBody}>
        <div className={styles.optBar}>
          <div className={styles.bar} style={{ width: `${pct(h.cents, goal || 1)}%` }} />
        </div>
        <div className={styles.note}>
          {h.next
            ? `${dollars(h.cents)} of ${dollars(h.next)} in the last 10 min. Tips fill the meter.`
            : 'MAX HYPE'}
        </div>
      </div>
    </div>
  );
}

export function SubscribePanel({ me, refresh }: { me: Me | null; refresh?: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [pay, setPay] = useState<string | null>(null);
  if (!me?.tips.enabled) return null;
  const go = async () => {
    setErr(null);
    const r = await api<{ clientSecret?: string }>('/api/live/subscribe', { method: 'POST' });
    if (r.ok && r.data.clientSecret) setPay(r.data.clientSecret);
    else setErr(r.data.error ?? 'Could not start checkout');
  };
  return (
    <div data-g="support" className={`glass-panel ${styles.panel}`}>
      {pay && (
        <PayModal
          clientSecret={pay}
          onClose={() => setPay(null)}
          onDone={() => {
            setPay(null);
            setTimeout(() => refresh?.(), 2500);
          }}
        />
      )}
      <div className={styles.panelHead}>
        <Icon name="crown" /> subscribe
      </div>
      {me.tips.testMode && <span className={styles.testRibbon}>TEST MODE</span>}
      <div className={styles.panelBody}>
        <div className={styles.stack}>
          {me.member ? (
            <span className={styles.note}>You are a member. The private chat is open.</span>
          ) : !me.profile ? (
            <span className={styles.note}>Sign in and pick a name to subscribe.</span>
          ) : (
            <button type="button" className={`${styles.btn} ${styles.btnSolid}`} onClick={go}>
              subscribe $19.99/month
            </button>
          )}
          <div className={styles.note}>
            The public chat is free for everyone. Subscribers also get the members-only room.
          </div>
          {err && <div className={styles.err}>{err}</div>}
        </div>
      </div>
    </div>
  );
}
