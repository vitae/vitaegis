import type { ReactNode } from 'react';
import styles from './live.module.css';

/** Custom stroke icons for the reaction picker. Chat stores them as :name: and renders them here. */
const PATHS: Record<string, string> = {
  flame: 'M12 3c1 3-3 5-3 9a4 4 0 0 0 8 0c0-2-1-3-2-4 0 2-1 3-2 3 1-3 0-6-1-8z',
  bolt: 'M13 2 5 14h6l-1 8 8-12h-6z',
  rocket: 'M12 2c4 2 6 6 5 11l-3 3-4-4 2-10zm-5 12-3 3 3-1m5 5 1-3 3-3',
  diamond: 'M6 3h12l4 6-10 12L2 9zM2 9h20M9 3 7 9l5 12m3-18 2 6-5 12',
  skull: 'M5 12a7 7 0 1 1 14 0v3h-2v4H7v-4H5zM9 13h.01M15 13h.01M11 17v2m2-2v2',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  crown: 'M3 8l4 4 5-7 5 7 4-4-2 11H5z',
  heart: 'M12 21S3 15 3 9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c0 6-9 12-9 12z',
  bitcoin:
    'M8 5v14m3-14v14M7 7h6a2.5 2.5 0 0 1 0 5H7m0 0h7a2.5 2.5 0 0 1 0 5H7M10 3v2m3-2v2m-3 14v2m3-2v2',
  cash: 'M3 7h18v10H3zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM6 10v.01M18 14v.01',
  moneybag:
    'M9 3h6l-1.5 3h-3zM10 6C6 9 4 12 4 15a5 5 0 0 0 5 5h6a5 5 0 0 0 5-5c0-3-2-6-6-9M12 10v8m-2-6c0-1 4-1 4 0s-4 1-4 3 4 2 4 0',
  gold: 'M3 17l2-6h14l2 6zM8 11l1.5-5h5L16 11M7 14h.01M12 14h.01M17 14h.01',
  up: 'M12 4 4 14h5v6h6v-6h5z',
  down: 'M12 20 4 10h5V4h6v6h5z',
  bull: 'M3 5c1 4 3 5 5 5m13-5c-1 4-3 5-5 5M8 10h8v6a4 4 0 0 1-8 0zm2 5h.01M14 15h.01',
  bear: 'M5 4a3 3 0 0 0-1 5 7 7 0 1 0 16 0 3 3 0 0 0-1-5 4 4 0 0 0-4 1h-6a4 4 0 0 0-4-1zM10 13h.01M14 13h.01M10 17c1 1 3 1 4 0',
};

export const ICON_NAMES = Object.keys(PATHS);
export const EMOJI_QUICK = ['₿', '🚀', '⚡', '💵', '💰', '🪙', '💎', '🔥', '📈', '📉', '🫡', '👀'];

const BTC_ICONS = new Set(['bitcoin', 'bolt']);

export function Icon({ name }: { name: string }) {
  const d = PATHS[name];
  if (!d) return <>{`:${name}:`}</>;
  return (
    <svg
      className={styles.icon}
      style={BTC_ICONS.has(name) ? { color: '#ff8000' } : undefined}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={name}
    >
      <path d={d} />
    </svg>
  );
}

const TOKEN = /(:[a-z]+:|@[A-Za-z0-9_]{3,20})/g;

/** Message text → text, SVG icons for :name: and highlighted @mentions. */
export function renderBody(body: string, me?: string | null): ReactNode[] {
  return body.split(TOKEN).map((part, i) => {
    if (/^:[a-z]+:$/.test(part) && PATHS[part.slice(1, -1)])
      return <Icon key={i} name={part.slice(1, -1)} />;
    if (/^@\w/.test(part)) {
      const self = me && part.slice(1).toLowerCase() === me.toLowerCase();
      return (
        <span key={i} className={styles.mention} data-self={self ? '1' : undefined}>
          {part}
        </span>
      );
    }
    return part;
  });
}

export function nameColor(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  if (h >= 75 && h <= 165) h = (h + 100) % 360;
  return `hsl(${h} 85% 68%)`;
}
