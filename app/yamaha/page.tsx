import type { Metadata } from 'next';
import Link from 'next/link';

const title = 'Yamaha Festival Rig | VITAEGIS';
const description =
  'One Yamaha DXS18XLF sub, two DZR15 tops and an Anker SOLIX F3800 Plus: specs, price quote and where to buy on Oʻahu.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/yamaha' },
  openGraph: { title, description, type: 'website' },
};

const CHECKED = 'December 12, 2026';

type Unit = {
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

const UNITS: Unit[] = [
  {
    id: 'sub',
    role: 'Subwoofer',
    name: 'Yamaha DXS18XLF',
    qty: 1,
    line: 'Powered 18-inch bass-reflex sub, centered on the ground.',
    image:
      'https://usa.yamaha.com/files/dxs18xlf_qtr_right_tcm152-1710218.jpg?impolicy=resize&imwid=735&imhei=735',
    alt: 'Yamaha DXS18XLF powered subwoofer, front quarter view',
    stats: [
      ['Low end', '30 Hz'],
      ['Max SPL', '136 dB'],
      ['Weight', '107.8 lb'],
    ],
    specs: [
      ['Type', 'Powered subwoofer, bass-reflex'],
      ['Frequency range (−10 dB)', '30 Hz – 150 Hz'],
      ['Maximum output (1 m, on axis)', '136 dB SPL peak'],
      ['Driver', '18" cone, 4" voice coil, ferrite magnet'],
      ['Amplifier', 'Class-D, 1600 W dynamic, 1200 W continuous'],
      ['Processing', '96 kHz DSP, D-XSUB (Normal, Boost, Xtended LF), cardioid mode'],
      ['Inputs', '2 × XLR/TRS combo, line level'],
      ['Outputs', '2 × XLR, thru or DSP out'],
      ['Power draw', '40 W idle, 180 W at 1/8 power'],
      ['Pole socket', '35 mm and M20 threaded'],
      ['Dimensions (W × H × D)', '21.7 × 25.9 × 28.3 in (550 × 657 × 720 mm)'],
      ['Net weight', '107.8 lb (48.9 kg)'],
      ['Cabinet', 'Plywood, polyurea coating'],
    ],
    source: {
      label: 'Yamaha DXS XLF Series',
      href: 'https://usa.yamaha.com/business/audio/products/speakers/dxs-xlf/',
    },
  },
  {
    id: 'tops',
    role: 'Tops',
    name: 'Yamaha DZR15',
    qty: 2,
    line: 'Powered 15-inch two-way tops, one per side on stands.',
    image:
      'https://europe.yamaha.com/en/files/dzr15_qtr_right_tcm113-1636898.jpg?impolicy=resize&imwid=735&imhei=735',
    alt: 'Yamaha DZR15 powered loudspeaker, front quarter view',
    stats: [
      ['Range', '34 Hz – 20 kHz'],
      ['Max SPL', '139 dB'],
      ['Weight', '55.6 lb each'],
    ],
    specs: [
      ['Type', '2-way, bi-amped powered speaker, bass-reflex'],
      ['Frequency range (−10 dB)', '34 Hz – 20 kHz'],
      ['Coverage', '90° × 50°, rotatable horn'],
      ['Maximum output (1 m, on axis)', '139 dB SPL peak'],
      ['Low driver', '15" cone, 3" voice coil, neodymium magnet'],
      ['High driver', '1" throat compression driver, 2" voice coil, titanium diaphragm'],
      ['Crossover', '1.7 kHz, FIR-X'],
      ['Amplifier', 'Class-D, 2000 W dynamic, 950 W continuous'],
      ['Inputs', '2 × XLR/TRS combo, line level'],
      ['Outputs', '2 × XLR, thru or DSP out'],
      ['Power draw', '45 W idle, 150 W at 1/8 power'],
      ['Pole socket', '2 × 35 mm (0° or −7°)'],
      ['Rigging', '12 × M10 points'],
      ['Dimensions (W × H × D)', '17.7 × 30.0 × 18.1 in (450 × 761 × 460 mm)'],
      ['Net weight', '55.6 lb (25.2 kg)'],
      ['Cabinet', 'Plywood, polyurea coating'],
    ],
    source: {
      label: 'Yamaha DZR Series',
      href: 'https://europe.yamaha.com/en/business/audio/products/speakers/dzr/specs.html',
    },
  },
  {
    id: 'power',
    role: 'Off-grid power',
    name: 'Anker SOLIX F3800 Plus',
    qty: 1,
    line: 'The top of Anker’s F series: a wheeled 3.84 kWh battery that recharges from solar.',
    image:
      'https://cdn.shopify.com/s/files/1/0854/3820/2186/files/A1790P-_1_1000x.png?v=1741603455',
    alt: 'Anker SOLIX F3800 Plus portable power station',
    stats: [
      ['Capacity', '3,840 Wh'],
      ['Solar in', '3,200 W'],
      ['Weight', '136.7 lb'],
    ],
    specs: [
      ['Capacity', '3,840 Wh'],
      ['Battery', 'LFP, 3,000+ cycles'],
      ['AC output', '6,000 W, 120 V / 240 V'],
      ['Household outlets', '6 × NEMA 5-20R, 2,400 W max'],
      ['Other outlets', 'L14-30R, TT-30R, USB-C 100 W, USB-A, 12 V car'],
      ['Solar input', '2 × 11–165 V, 1,600 W each, 3,200 W total'],
      ['Wall charging', '1,800 W at 120 V'],
      ['Expansion', 'Up to 6 × BP3800 batteries, 26.9 kWh'],
      ['Dimensions (L × W × H)', '27.6 × 15.3 × 15.6 in with wheels'],
      ['Net weight', '136.7 lb'],
      ['Warranty', '5 years'],
    ],
    source: {
      label: 'Anker SOLIX F3800 Plus',
      href: 'https://www.ankersolix.com/products/f3800-plus',
    },
  },
];

type Line = { item: string; qty: number; each: number; was?: number; seller: string };

const QUOTE: Line[] = [
  { item: 'Yamaha DXS18XLF sub', qty: 1, each: 1739.99, seller: 'Guitar Center' },
  { item: 'Yamaha DZR15 top', qty: 2, each: 1330.24, was: 1564.99, seller: 'Guitar Center' },
];

const POWER_ESTIMATE = 2600;

type Extra = { item: string; note: string; qty: number; each: number };

const EXTRAS: Extra[] = [
  {
    item: 'Anker SOLIX PS400 solar panel',
    note: '400 W bifacial folding panel · 22 lb · IP68 · dealer price',
    qty: 2,
    each: 599.99,
  },
  {
    item: 'Anker SOLIX BP3800 expansion battery',
    note: 'Adds 3,840 Wh · 72.8 lb · last seen at Anker',
    qty: 1,
    each: 1799.99,
  },
];

const usd = (n: number, cents = true) =>
  n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });

const SALE = QUOTE.reduce((n, l) => n + l.each * l.qty, 0);
const REGULAR = QUOTE.reduce((n, l) => n + (l.was ?? l.each) * l.qty, 0);
const RIG_WEIGHT = 107.8 + 2 * 55.6;
const DRAW = 180 + 2 * 150;
const IDLE = 40 + 2 * 45;
const HOURS = Math.floor((3840 * 0.85) / DRAW);
const HOURS_EXPANDED = Math.floor((7680 * 0.85) / DRAW);
const EXTRAS_TOTAL = EXTRAS.reduce((n, e) => n + e.each * e.qty, 0);
const round10 = (n: number) => Math.round(n / 10) * 10;

type Seller = { name: string; kind: string; lines: string[]; href: string; cta: string };

const SELLERS: Seller[] = [
  {
    name: 'Guitar Center Pearl City',
    kind: 'Local pickup · speakers',
    lines: [
      '1000 Kamehameha Hwy, Suite 200',
      'Pearl City, HI 96782',
      '(808) 454-0020',
      'The only Guitar Center in Hawaiʻi. Call first to confirm stock.',
    ],
    href: 'https://stores.guitarcenter.com/hi/honolulu/181',
    cta: 'Store page',
  },
  {
    name: 'Musician’s Friend',
    kind: 'Online · speakers',
    lines: [
      'Carries both Yamaha models.',
      'Free ground shipping covers the 48 contiguous states only, so expect freight to Oʻahu.',
    ],
    href: 'https://www.musiciansfriend.com/pro-audio/yamaha-dzr15-2000w-15-2-way-powered-speaker/l50378000000000',
    cta: 'DZR15 listing',
  },
  {
    name: 'Anker SOLIX',
    kind: 'Online · power',
    lines: [
      `Sold direct. The F3800 Plus showed as sold out on ${CHECKED}.`,
      'Confirm shipping to Hawaiʻi before ordering: large lithium batteries ship ground.',
    ],
    href: 'https://www.ankersolix.com/products/f3800-plus',
    cta: 'F3800 Plus listing',
  },
];

const label = 'text-[11px] font-semibold uppercase tracking-[0.25em] text-vitae-green';
const box = 'rounded-2xl border border-[#00ff00]/30 p-5 sm:p-8';
const ext = { target: '_blank', rel: 'noopener noreferrer' } as const;

export default function YamahaPage() {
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
            Yamaha
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg font-light text-white/70">
            One 18-inch sub, two 15-inch tops and a solar battery. A festival rig for about 100
            people that fits in one truck.
          </p>
        </header>

        <section id="totals" className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[
            ['Speakers, sale', usd(SALE, false)],
            ['Speakers, regular', usd(REGULAR, false)],
            ['Speaker weight', `${Math.round(RIG_WEIGHT)} lb`],
            ['Runtime on battery', `~${HOURS} hr`],
          ].map(([k, v]) => (
            <div key={k} className="rounded-2xl border border-[#00ff00]/30 p-4 text-center">
              <p className={label}>{k}</p>
              <p className="mt-2 text-2xl font-bold tracking-[0.04em] sm:text-3xl">{v}</p>
            </div>
          ))}
        </section>

        <section id="rig" className="mt-6 grid gap-6 sm:grid-cols-3">
          {UNITS.map((u) => (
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
          <p className={label}>Price quote · checked {CHECKED}</p>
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
                {QUOTE.map((l) => (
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
                    {usd(SALE)}
                  </td>
                </tr>
                <tr>
                  <td className="py-3" colSpan={3}>
                    <span className="text-lg font-light text-white/90">Anker SOLIX F3800 Plus</span>
                    <span className="block text-xs uppercase tracking-widest text-white/45">
                      Estimate · sold out at Anker, no live price
                    </span>
                  </td>
                  <td className="py-3 text-right font-mono text-white/70">
                    ~{usd(POWER_ESTIMATE, false)}
                  </td>
                </tr>
                <tr>
                  <td className="py-4 text-lg font-bold uppercase tracking-[0.08em]" colSpan={3}>
                    With power
                  </td>
                  <td className="py-4 text-right font-mono text-xl text-vitae-green">
                    ~{usd(round10(SALE + POWER_ESTIMATE), false)}
                  </td>
                </tr>
                {EXTRAS.map((e) => (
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
                    ~{usd(round10(SALE + POWER_ESTIMATE + EXTRAS_TOTAL), false)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-4 font-light text-white/60">
            At regular price the speakers come to {usd(REGULAR)}. Totals leave out Hawaiʻi tax,
            freight to Oʻahu, speaker stands, cables and covers.
          </p>
        </section>

        <section id="buy" className="mt-6 grid gap-6 sm:grid-cols-3">
          {SELLERS.map((s) => (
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
          <p className="mt-4 text-lg font-light text-white/90">
            Yamaha rates the three speakers at {DRAW} W combined at 1/8 power and {IDLE} W idle.
            Against 3,840 Wh, allowing about 15% for inverter loss, that is roughly {HOURS} hours of
            music on one charge, or about {HOURS_EXPANDED} hours with the BP3800 added. Two PS400
            panels are rated at 800 W together, more than the rig draws at that level, so in strong
            sun the battery can hold its charge while the music plays.
          </p>
          <p className="mt-3 font-light text-white/60">
            An estimate from rated figures, not a measurement. Hard bass at high volume draws more.
          </p>
        </section>

        {UNITS.map((u) => (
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
          Product photos and specifications are from Yamaha and Anker. Prices checked {CHECKED} and
          change often.
        </p>
      </div>
    </main>
  );
}
