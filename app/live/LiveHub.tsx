'use client';

import Link from 'next/link';
import { useState } from 'react';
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
  const on = mode === 'webrtc' || mode === 'hls';

  return (
    <main className={`${styles.root} ${themed ? styles.alch : ''}`}>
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
      <div className={styles.grid3}>
        <div className={`${styles.col} ${styles.colSide}`}>
          <Board state={state} />
          <SubscribePanel me={me} />
          <HypePanel state={state} />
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
        <div className={`${styles.col} ${styles.colMid}`}>
          <div className={`glass-panel ${styles.panel}`}>
            <Player onMode={setMode} />
          </div>
          <TipAlert tip={newTip} />
        </div>
        <div className={styles.col}>
          {ready && <Chat me={me} onProfile={refresh} />}
          {ready && <MembersChat me={me} />}
        </div>
      </div>
    </main>
  );
}
