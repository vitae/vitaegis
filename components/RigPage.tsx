import Link from 'next/link';
import type { ReactNode } from 'react';

export type RigUnit = {
  id: string;
  role: string;
  name: string;
  qty: number;
  line: string;
  image: string;
  alt: string;
  stats: [string, string][];
  specs: [string, string][];
  source: { label: string; href: string };
};

export type RigLine = { item: string; qty: number; each: number; was?: number; seller: string };
export type RigExtra = { item: string; note: string; qty: number; each: number };
export type RigSeller = { name: string; kind: string; lines: string[]; href: string; cta: string };

export type RigProps = {
  title: string;
  tagline: string;
  checked: string;
  totals: [string, string][];
  units: RigUnit[];
  quote: RigLine[];
  power: { item: string; note: string; estimate: number };
  extras: RigExtra[];
  quoteNote: string;
  sellers: RigSeller[];
  runtime: { body: ReactNode; note: string };
  credit: string;
};

export const usd = (n: number, cents = true) =>
  n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });

export const round10 = (n: number) => Math.round(n / 10) * 10;
export const lineTotal = (lines: { qty: number; each: number }[]) =>
  lines.reduce((n, l) => n + l.each * l.qty, 0);

const label = 'text-[11px] font-semibold uppercase tracking-[0.25em] text-vitae-green';
const box = 'rounded-2xl border border-[#00ff00]/30 p-5 sm:p-8';
const ext = { target: '_blank', rel: 'noopener noreferrer' } as const;

export default function RigPage({
  title,
  tagline,
  checked,
  totals,
  units,
  quote,
  power,
  extras,
  quoteNote,
  sellers,
  runtime,
  credit,
}: RigProps) {
  const sale = lineTotal(quote);
  return (
    <main
      className="min-h-screen w-full bg-black text-left text-white"
      style={{ fontFamily: "'Jost', sans-serif" }}
    >
      <div className="mx-auto max-w-4xl px-4 pb-32 pt-10 sm:px-6">
        <Link href="/music" className={`${label} hover:text-white`}>
          Music
        </Link>

        <header className="py-16 text-center">
          <p className={label}>Vitaegis Sound</p>
          <h1
            className="mt-4 text-5xl font-bold uppercase tracking-[0.18em] text-vitae-green sm:text-7xl"
            style={{ textShadow: '0 0 24px rgba(0,255,0,0.45)' }}
          >
            {title}
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg font-light text-white/70">{tagline}</p>
        </header>

        <section id="totals" className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {totals.map(([k, v]) => (
            <div key={k} className="rounded-2xl border border-[#00ff00]/30 p-4 text-center">
              <p className={label}>{k}</p>
              <p className="mt-2 text-2xl font-bold tracking-[0.04em] sm:text-3xl">{v}</p>
            </div>
          ))}
        </section>

        <section id="rig" className="mt-6 grid gap-6 sm:grid-cols-3">
          {units.map((u) => (
            <a
              key={u.id}
              href={`#${u.id}`}
              className={`${box} flex flex-col hover:border-[#00ff00]`}
            >
              <div className="aspect-square overflow-hidden rounded-xl bg-white">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={u.image}
                  alt={u.alt}
                  width={735}
                  height={735}
                  loading="lazy"
                  className="h-full w-full object-contain p-3"
                />
              </div>
              <p className={`${label} mt-5`}>
                {u.role} · ×{u.qty}
              </p>
              <h2 className="mt-2 text-2xl font-bold tracking-[0.04em]">{u.name}</h2>
              <p className="mt-2 font-light text-white/70">{u.line}</p>
              <dl className="mt-auto space-y-1 pt-5 font-mono text-xs uppercase tracking-widest text-white/60">
                {u.stats.map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3">
                    <dt>{k}</dt>
                    <dd className="text-right text-vitae-green">{v}</dd>
                  </div>
                ))}
              </dl>
            </a>
          ))}
        </section>

        <section id="quote" className={`${box} mt-6`}>
          <p className={label}>Price quote · checked {checked}</p>
          <div className="mt-6 overflow-x-auto">
            <table className="w-full min-w-[520px] text-left">
              <thead>
                <tr className="font-mono text-xs uppercase tracking-widest text-white/45">
                  <th className="pb-3 font-normal">Item</th>
                  <th className="pb-3 text-right font-normal">Qty</th>
                  <th className="pb-3 text-right font-normal">Each</th>
                  <th className="pb-3 text-right font-normal">Subtotal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {quote.map((l) => (
                  <tr key={l.item}>
                    <td className="py-3">
                      <span className="text-lg font-light text-white/90">{l.item}</span>
                      <span className="block text-xs uppercase tracking-widest text-white/45">
                        {l.seller}
                        {l.was ? ` · regular ${usd(l.was)}` : ''}
                      </span>
                    </td>
                    <td className="py-3 text-right font-mono text-white/70">{l.qty}</td>
                    <td className="py-3 text-right font-mono text-white/70">{usd(l.each)}</td>
                    <td className="py-3 text-right font-mono text-white/90">
                      {usd(l.each * l.qty)}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td className="py-4 text-lg font-bold uppercase tracking-[0.08em]" colSpan={3}>
                    Speakers total
                  </td>
                  <td className="py-4 text-right font-mono text-xl text-vitae-green">
                    {usd(sale)}
                  </td>
                </tr>
                <tr>
                  <td className="py-3" colSpan={3}>
                    <span className="text-lg font-light text-white/90">{power.item}</span>
                    <span className="block text-xs uppercase tracking-widest text-white/45">
                      {power.note}
                    </span>
                  </td>
                  <td className="py-3 text-right font-mono text-white/70">
                    ~{usd(power.estimate, false)}
                  </td>
                </tr>
                <tr>
                  <td className="py-4 text-lg font-bold uppercase tracking-[0.08em]" colSpan={3}>
                    With power
                  </td>
                  <td className="py-4 text-right font-mono text-xl text-vitae-green">
                    ~{usd(round10(sale + power.estimate), false)}
                  </td>
                </tr>
                {extras.map((e) => (
                  <tr key={e.item}>
                    <td className="py-3">
                      <span className="text-lg font-light text-white/90">{e.item}</span>
                      <span className="block text-xs uppercase tracking-widest text-white/45">
                        Extra · {e.note}
                      </span>
                    </td>
                    <td className="py-3 text-right font-mono text-white/70">{e.qty}</td>
                    <td className="py-3 text-right font-mono text-white/70">{usd(e.each)}</td>
                    <td className="py-3 text-right font-mono text-white/90">
                      {usd(e.each * e.qty)}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td className="py-4 text-lg font-bold uppercase tracking-[0.08em]" colSpan={3}>
                    With extras
                  </td>
                  <td className="py-4 text-right font-mono text-xl text-vitae-green">
                    ~{usd(round10(sale + power.estimate + lineTotal(extras)), false)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-4 font-light text-white/60">{quoteNote}</p>
        </section>

        <section id="buy" className="mt-6 grid gap-6 sm:grid-cols-3">
          {sellers.map((s) => (
            <div key={s.name} className={`${box} flex flex-col`}>
              <p className={label}>{s.kind}</p>
              <h2 className="mt-2 text-xl font-bold tracking-[0.04em]">{s.name}</h2>
              <div className="mt-3 space-y-1 font-light text-white/70">
                {s.lines.map((l) => (
                  <p key={l}>{l}</p>
                ))}
              </div>
              <a
                href={s.href}
                {...ext}
                className={`${label} mt-auto inline-block pt-5 hover:text-white`}
              >
                {s.cta}
              </a>
            </div>
          ))}
        </section>

        <section id="runtime" className={`${box} mt-6`}>
          <p className={label}>Running it on the battery</p>
          <p className="mt-4 text-lg font-light text-white/90">{runtime.body}</p>
          <p className="mt-3 font-light text-white/60">{runtime.note}</p>
        </section>

        {units.map((u) => (
          <section key={u.id} id={u.id} className={`${box} mt-6 scroll-mt-6`}>
            <p className={label}>
              {u.role} · ×{u.qty}
            </p>
            <h2 className="mt-2 text-3xl font-bold tracking-[0.08em]">{u.name}</h2>
            <dl className="mt-6 divide-y divide-white/10">
              {u.specs.map(([k, v]) => (
                <div key={k} className="grid gap-x-6 gap-y-1 py-2.5 sm:grid-cols-[14rem_1fr]">
                  <dt className="text-xs uppercase leading-7 tracking-widest text-white/45">{k}</dt>
                  <dd className="text-lg font-light text-white/90">{v}</dd>
                </div>
              ))}
            </dl>
            <a
              href={u.source.href}
              {...ext}
              className={`${label} mt-6 inline-block hover:text-white`}
            >
              Source: {u.source.label}
            </a>
          </section>
        ))}

        <p className="mt-10 text-center text-xs uppercase tracking-widest text-white/45">
          {credit}
        </p>
      </div>
    </main>
  );
}
