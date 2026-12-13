import type { Metadata } from 'next';
import RigPage, {
  lineTotal,
  usd,
  type RigLine,
  type RigSeller,
  type RigUnit,
} from '@/components/RigPage';
import {
  ANKER_SELLER,
  CAPACITY_WH,
  CHECKED,
  EXPANDED_WH,
  EXPANSION_NAME,
  EXTRAS,
  INVERTER_FACTOR,
  POWER,
  POWER_UNIT,
} from '@/lib/rig-power';

const title = 'BASSBOSS Festival Rig | VITAEGIS';
const description =
  'One BASSBOSS Makara dual 21-inch sub, two DV12-MK3 tops and an Anker SOLIX S5000: specs, price quote and where to buy.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/bassboss' },
  openGraph: { title, description, type: 'website' },
};

const UNITS: RigUnit[] = [
  {
    id: 'sub',
    role: 'Subwoofer',
    name: 'BASSBOSS Makara-MK3',
    qty: 1,
    line: 'Powered dual 21-inch sub, laid flat and centered on the ground.',
    image:
      'https://bassboss.com/images/products/makara-mk3/makara-mk3-double-21-powered-sub-showcase.webp',
    alt: 'BASSBOSS Makara-MK3 double 21-inch powered subwoofer',
    stats: [
      ['Low end', '23 Hz'],
      ['Peak SPL', '143 dB'],
      ['Weight', '294 lb'],
    ],
    specs: [
      ['Type', 'Double 21" self-powered 6th-order hybrid subwoofer'],
      ['Frequency response (±3 dB)', '23 Hz – 100 Hz'],
      ['Maximum sustained output', '140 dB SPL at 1 m, half-space'],
      ['Peak SPL', '143 dB'],
      ['Drivers', '2 × 21" neodymium, 4.5" voice coils'],
      ['Amplifier', 'Class-D, 5,000 W (2 × 2,500 W)'],
      ['Processing', '96 kHz DSP, 28 onboard presets, ControlBASS'],
      ['Signal', 'XLR in, XLR pass-through out'],
      ['Power connectors', 'powerCON True1 TOP in (IP65) and out'],
      ['Current draw', '9 A at 120 V, nominal'],
      ['Dimensions (H × W × D)', '28.3 × 48.0 × 35.8 in (718 × 1219 × 910 mm), with feet'],
      ['Net weight', '294 lb (133 kg)'],
      ['Cabinet', '18 mm Baltic birch, textured polyurea coating'],
    ],
    source: { label: 'BASSBOSS Makara-MK3', href: 'https://bassboss.com/makara' },
  },
  {
    id: 'tops',
    role: 'Tops',
    name: 'BASSBOSS DV12-MK3',
    qty: 2,
    line: 'Powered 12-inch two-way tops, one per side on stands.',
    image:
      'https://bassboss.com/images/products/dv12-mk3/dv12-mk3-single-12-powered-top-showcase.webp',
    alt: 'BASSBOSS DV12-MK3 single 12-inch powered top',
    stats: [
      ['Range', '45 Hz – 19 kHz'],
      ['Peak SPL', '134 dB'],
      ['Weight', '63 lb each'],
    ],
    specs: [
      ['Type', '2-way active, vented, full-range'],
      ['Frequency response (±3 dB)', '45 Hz – 19 kHz'],
      ['Dispersion', '120° × 20°'],
      ['Maximum sustained output', '128 dB SPL at 1 m, half-space'],
      ['Peak SPL', '134 dB'],
      ['Low driver', '12" neodymium woofer, 4" voice coil'],
      ['High driver', '3" compression driver, 1.4" exit'],
      ['Amplifier', 'Class-D, 3,200 W (2,400 W low, 800 W high)'],
      ['Processing', '96 kHz DSP, 20 onboard presets, ControlBASS'],
      ['Signal', 'XLR in, XLR pass-through out'],
      ['Current draw', '4.6 A at 120 V, nominal'],
      ['Pole socket', '35 mm steel'],
      ['Rigging', '8 × M10 fly points'],
      ['Dimensions (H × W × D)', '24.6 × 14.2 × 19.1 in (626 × 360 × 485 mm)'],
      ['Net weight', '63 lb (28 kg)'],
      ['Cabinet', '15 mm birch plywood, textured polyurea coating'],
    ],
    source: { label: 'BASSBOSS DV12-MK3', href: 'https://bassboss.com/dv12' },
  },
  POWER_UNIT,
];

const QUOTE: RigLine[] = [
  { item: 'BASSBOSS Makara-MK3 sub', qty: 1, each: 7995, seller: 'BASSBOSS retail' },
  { item: 'BASSBOSS DV12-MK3 top', qty: 2, each: 3495, seller: 'BASSBOSS retail' },
];

const SECOND_SUB = 7995;
const TOTAL = lineTotal(QUOTE);
const RIG_WEIGHT = 294 + 2 * 63;
const AMPS = 9 + 2 * 4.6;
const DRAW = Math.round(AMPS * 120);
const MINUTES = Math.round(((CAPACITY_WH * INVERTER_FACTOR) / DRAW) * 6) * 10;
const MINUTES_EXPANDED = Math.round(((EXPANDED_WH * INVERTER_FACTOR) / DRAW) * 6) * 10;
const hm = (m: number) => (m % 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m / 60} hr`);

const SELLERS: RigSeller[] = [
  {
    name: 'Guitar Center Pearl City',
    kind: 'Order through the store',
    lines: [
      '1000 Kamehameha Hwy, Suite 200',
      'Pearl City, HI 96782',
      '(808) 454-0020',
      'Guitar Center lists both models online. Ask the store to order them in and quote freight.',
    ],
    href: 'https://www.guitarcenter.com/BASSBOSS/Makara-dBL21-MK3-Dual-21-Powered-Sub-1500000420214.gc',
    cta: 'Makara listing',
  },
  {
    name: 'BASSBOSS',
    kind: 'Direct · speakers',
    lines: [
      'Retail prices on this page are BASSBOSS’s own.',
      'A 294 lb cabinet ships by freight, so get the Oʻahu charge quoted before ordering.',
    ],
    href: 'https://bassboss.com/makara',
    cta: 'Makara page',
  },
  ANKER_SELLER,
];

export default function BassbossPage() {
  return (
    <RigPage
      title="Bassboss"
      tagline="One dual 21-inch sub, two 12-inch tops and a solar battery. Bass down to 23 Hz for a crowd far bigger than 100."
      checked={CHECKED}
      totals={[
        ['Speakers', usd(TOTAL, false)],
        ['With a second sub', usd(TOTAL + SECOND_SUB, false)],
        ['Speaker weight', `${RIG_WEIGHT} lb`],
        ['Runtime on battery', `~${hm(MINUTES)}`],
      ]}
      units={UNITS}
      quote={QUOTE}
      power={POWER}
      extras={EXTRAS}
      quoteNote={`A second Makara adds ${usd(SECOND_SUB, false)} and 294 lb, for ${usd(TOTAL + SECOND_SUB, false)} in speakers. Dealers sometimes discount both models. Totals leave out Hawaiʻi tax, freight to Oʻahu, speaker stands, cables and covers.`}
      sellers={SELLERS}
      runtime={{
        body: `BASSBOSS lists a nominal draw of 9 A for the Makara and 4.6 A for each DV12, about ${DRAW.toLocaleString('en-US')} W for the rig at 120 V. Against ${CAPACITY_WH.toLocaleString('en-US')} Wh, allowing about 15% for inverter loss, that is roughly ${hm(MINUTES)} on one charge, or about ${hm(MINUTES_EXPANDED)} with the ${EXPANSION_NAME} added. Two PS400 panels are rated at 800 W together, well under what the rig draws at that level, so solar slows the drain but does not cover it.`,
        note: 'An estimate from nominal figures, not a measurement. Real draw follows the music and the volume, and is often lower.',
      }}
      credit={`Product photos and specifications are from BASSBOSS and Anker. Prices checked ${CHECKED} and change often.`}
    />
  );
}
