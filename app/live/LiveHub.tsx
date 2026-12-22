'use client';

import Link from 'next/link';
import { useState } from 'react';
import BtcWindow from './BtcWindow';
import Chat from './Chat';
import {
  BtcPanel,
  Board,
  HypePanel,
  SubscribePanel,
  PollPanel,
  TipAlert,
  TipPanel,
  useLiveState,
} from './Panels';
import MatrixRainLazy from '@/components/MatrixRainLazy';
import MembersChat from './MembersChat';
import Player from './Player';
import { useMe } from './useLive';
import { supabaseBrowser } from '@/lib/supabase-browser';
import styles from './live.module.css';

export default function LiveHub({ themed = false }: { themed?: boolean }) {
  const { me, refresh, ready } = useMe();
  const { state, reload, newTip } = useLiveState();
  const [mode, setMode] = useState('connecting');
  const [hidden, setHidden] = useState(false);
  const [tab, setTab] = useState<'chat' | 'support' | 'poll' | 'chart'>('chat');
  const on = mode === 'webrtc' || mode === 'hls';

  return (
    <main className={`${styles.root} ${themed ? styles.alch : ''}`} data-tab={tab}>
      <MatrixRainLazy />
      <header className={styles.top}>
        <Link href="/" className={styles.brand}>
          VITAEGIS<b>/LIVE</b>
        </Link>
        <span className={`${styles.chip} ${on ? styles.chipOn : ''}`}>
          {on ? '● on air' : 'offline'}
        </span>
        {me?.tips.testMode && (
          <span className={`${styles.chip} ${styles.chipWarn}`}>tips in test mode</span>
        )}
        <span className={styles.spacer} />
        {me?.owner && (
          <Link href="/live/admin" className={styles.chip}>
            admin
          </Link>
        )}
        <Link href="/rmtp" className={styles.chip}>
          how it works
        </Link>
        {me?.signedIn && (
          <button
            type="button"
            className={styles.btn}
            onClick={() => supabaseBrowser()?.auth.signOut().then(refresh)}
          >
            sign out {me.profile?.display_name ?? ''}
          </button>
        )}
      </header>
      <div className={styles.stage}>
        <div className={styles.stageVideo}>
          <Player onMode={setMode} />
        </div>
        <button
          type="button"
          className={`${styles.btn} ${styles.stageToggle}`}
          onClick={() => setHidden((h) => !h)}
        >
          {hidden ? 'show panels' : 'hide panels'}
        </button>
        <nav className={styles.mTabs} aria-label="Live sections">
          {(
            [
              ['chat', 'Chat'],
              ['support', 'Support'],
              ['poll', 'Poll'],
              ['chart', 'BTC'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`${styles.mTab} ${tab === k ? styles.mTabOn : ''}`}
              aria-pressed={tab === k}
              onClick={() => setTab(k)}
            >
              {label}
            </button>
          ))}
        </nav>
        <TipAlert tip={newTip} />
        {!hidden && (
          <>
            <div className={`${styles.ov} ${styles.ovL}`}>
              <Board state={state} />
              <HypePanel state={state} />
              <SubscribePanel me={me} refresh={() => void refresh()} />
              <PollPanel
                state={state}
                me={me}
                reload={() => {
                  reload();
                  void refresh();
                }}
              />
              <TipPanel me={me} />
              <BtcPanel />
            </div>
            <div className={`${styles.ov} ${styles.ovR}`}>
              {ready && <Chat me={me} onProfile={refresh} />}
              {ready && <MembersChat me={me} />}
            </div>
          </>
        )}
      </div>
      <div className={styles.btcWide} data-g="chart">
        <BtcWindow />
      </div>
    </main>
  );
}
