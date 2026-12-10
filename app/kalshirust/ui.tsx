'use client';

// Formatters and the small table and tile pieces every section of /kalshirust shares.

import { useEffect, useState } from 'react';

import { kalshiUrl, shortTicker, WINDOW_SECS } from '@/lib/kalshirust';

export const MAGENTA = '#ff00ff';
export const TARGET_YELLOW = '#ffff00';

const HST = 'Pacific/Honolulu';

export const hst = (iso: string | number | null | undefined, seconds = false) =>
  iso == null
    ? '—'
    : new Date(iso).toLocaleString('en-US', {
        timeZone: HST,
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        ...(seconds ? { second: '2-digit' } : {}),
      });
export const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-US', { timeZone: HST, hour: 'numeric', minute: '2-digit' });
export const clockSeconds = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-US', {
    timeZone: HST,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
export const day = (ms: number) =>
  new Date(ms).toLocaleDateString('en-US', { timeZone: HST, month: 'short', day: 'numeric' });
export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
export const plusMmss = (s: number) => `+${mmss(s)}`;
export const intoWindow = (secondsLeft: number) =>
  Math.min(WINDOW_SECS, Math.max(0, WINDOW_SECS - secondsLeft));
export const countdown = (s: number) =>
  s >= 3600
    ? `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
    : mmss(s);
export const cents = (n: number | null | undefined, digits = 0) =>
  n == null ? '—' : `${n.toFixed(digits)}¢`;
export const pct = (x: number | null | undefined, digits = 0) =>
  x == null ? '—' : `${(x * 100).toFixed(digits)}%`;
export const signedPct = (x: number | null, digits = 1) =>
  x == null ? '—' : `${x >= 0 ? '+' : '−'}${pct(Math.abs(x), digits)}`;
export const usd = (n: number | null | undefined) =>
  n == null
    ? '—'
    : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const tone = (n: number | null | undefined) =>
  n == null
    ? 'text-white/60'
    : n > 0
      ? 'text-vitae-green'
      : n < 0
        ? 'text-vitae-red'
        : 'text-white';

/** A numbered section with its title, a one-line description and an anchor for the page nav. */
export function Section({
  id,
  index,
  title,
  note,
  aside,
  fold = false,
  children,
}: {
  id: string;
  index: string;
  title: React.ReactNode;
  note?: React.ReactNode;
  aside?: React.ReactNode;
  /** On a phone the section starts closed behind its heading; wider screens always show it. */
  fold?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(!fold);
  useEffect(() => {
    if (!fold) return;
    const onHash = () => {
      if (window.location.hash === `#${id}`) setOpen(true);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [fold, id]);
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="mt-10 scroll-mt-20 sm:mt-14">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b border-white/10 pb-3">
        <div className="flex min-w-0 flex-1 items-baseline gap-3">
          <span className="text-xs font-semibold tracking-[0.2em] text-vitae-green [text-shadow:0_0_10px_rgba(0,255,0,0.7)]">
            {index}
          </span>
          <h2
            id={`${id}-heading`}
            className="text-base font-semibold uppercase tracking-[0.16em] text-white sm:text-lg sm:tracking-[0.2em]"
          >
            {title}
          </h2>
        </div>
        {aside}
        {fold && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-body`}
            onClick={() => setOpen((o) => !o)}
            className="rounded-md border border-vitae-green/40 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.2em] text-vitae-green sm:hidden shrink-0 self-center"
          >
            {open ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      <div id={`${id}-body`} className={open ? undefined : 'hidden sm:block'}>
        {note && <p className="mt-3 max-w-3xl text-sm leading-relaxed text-white/60">{note}</p>}
        <div className="mt-5">{children}</div>
      </div>
    </section>
  );
}

/** The word paper, or any paper figure, in the paper account's cyan. */
export const Paper = ({ children = 'paper' }: { children?: React.ReactNode }) => (
  <span className="text-vitae-cyan">{children}</span>
);

export const SubHead = ({ children }: { children: React.ReactNode }) => (
  <h3 className="text-[11px] font-semibold uppercase tracking-[0.2em] text-white/60">{children}</h3>
);

export function Stat({
  label,
  value,
  sub,
  toneClass = 'text-white',
  href,
  badge,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  sub?: string;
  toneClass?: string;
  href?: string;
  badge?: React.ReactNode;
}) {
  return (
    <div className="glass-panel rounded-xl p-3 sm:p-4">
      <p className="text-[10px] uppercase tracking-[0.16em] text-white/60 sm:text-[11px] sm:tracking-[0.2em]">
        {label}
      </p>
      <p
        className={`mt-1.5 truncate text-xl font-semibold sm:mt-2 sm:text-2xl ${toneClass}`}
        style={{ fontVariantNumeric: 'normal' }}
        title={typeof value === 'string' ? value : undefined}
      >
        {href ? <ExternalLink href={href}>{value}</ExternalLink> : value}
        {badge}
      </p>
      {sub && <p className="mt-1 text-xs text-white/60">{sub}</p>}
    </div>
  );
}

export const ExternalLink = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className="underline decoration-white/25 underline-offset-4 hover:decoration-vitae-green"
  >
    {children}
    <span className="ml-1 text-[0.7em] text-white/60" aria-hidden>
      ↗
    </span>
  </a>
);

export const TickerLink = ({
  ticker,
  className = '',
}: {
  ticker: string | null;
  className?: string;
}) =>
  ticker ? (
    <span className={className}>
      <ExternalLink href={kalshiUrl(ticker)}>
        <span title={ticker} className="whitespace-nowrap">
          {shortTicker(ticker)}
        </span>
      </ExternalLink>
    </span>
  ) : (
    <span className={className}>—</span>
  );

export const Th = ({ children, right }: { children?: React.ReactNode; right?: boolean }) => (
  <th className={`px-2 py-3 font-medium sm:px-3 ${right ? 'text-right' : ''}`}>{children}</th>
);
export const Td = ({
  children,
  right,
  className = '',
  title,
}: {
  children?: React.ReactNode;
  right?: boolean;
  className?: string;
  title?: string;
}) => (
  <td
    title={title}
    className={`whitespace-nowrap px-2 py-2 sm:px-3 ${right ? 'text-right' : ''} ${className}`}
  >
    {children}
  </td>
);
