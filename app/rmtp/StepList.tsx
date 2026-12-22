'use client';

import { useState } from 'react';
import styles from './rmtp.module.css';
import { STEPS } from './steps';

const OWNER: Record<string, string> = { you: 'you', claude: 'Claude', both: 'you + Claude' };

export default function StepList() {
  const [copied, setCopied] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000);
    } catch {
      setOpen(id);
    }
  };

  return (
    <ol className={styles.roadmap}>
      {STEPS.map((s, i) => (
        <li key={s.id} className={styles.card}>
          <div className={styles.roadHead}>
            <span className={styles.roadNum}>{i + 1}</span>
            <div>
              <h3 style={{ margin: 0, color: '#fff' }}>{s.title}</h3>
              <div className={styles.note}>{s.summary}</div>
            </div>
            <span className={styles.roadWho}>{OWNER[s.owner]}</span>
          </div>
          <div className={styles.roadBtns}>
            <button type="button" className={styles.roadBtn} onClick={() => copy(s.id, s.prompt)}>
              {copied === s.id ? 'copied' : 'copy Claude prompt'}
            </button>
            <button
              type="button"
              className={styles.roadBtn}
              onClick={() => setOpen(open === s.id ? null : s.id)}
            >
              {open === s.id ? 'hide prompt' : 'show prompt'}
            </button>
          </div>
          {open === s.id && (
            <div className={styles.code} style={{ whiteSpace: 'pre-wrap' }}>
              {s.prompt}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
