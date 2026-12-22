'use client';

import { useEffect } from 'react';
import { Board, PollPanel, TipAlert, useLiveState } from '../Panels';
import styles from '../live.module.css';

/** OBS browser source: transparent background, no sign-in, no controls. 540 x 1080 works well. */
export default function Overlay() {
  const { state, newTip } = useLiveState();

  useEffect(() => {
    const prev = document.body.style.background;
    document.body.style.background = 'transparent';
    document.documentElement.style.background = 'transparent';
    return () => {
      document.body.style.background = prev;
    };
  }, []);

  const bot = state?.bot[0];
  return (
    <div className={`${styles.root} ${styles.overlay}`} style={{ background: 'transparent' }}>
      <TipAlert tip={newTip} />
      <PollPanel state={state} readOnly />
      <Board state={state} />
      {bot && (
        <div className={styles.panel}>
          <div className={styles.panelHead}>
            <span className={`${styles.badge} ${styles.badge_BOT}`}>BOT</span> vitaegis_bot
          </div>
          <div className={styles.panelBody}>{bot.body}</div>
        </div>
      )}
    </div>
  );
}
