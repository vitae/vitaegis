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

const title = 'Electro-Voice Festival Rig | VITAEGIS';
const description =
  'One Electro-Voice ETX-18SP sub, two ETX-15P tops and an Anker SOLIX S5000: specs, price quote and where to buy on Oʻahu.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/ev' },
  openGraph: { title, description, type: 'website' },
};

const UNITS: RigUnit[] = [
  {
    id: 'sub',
    role: 'Subwoofer',
    name: 'Electro-Voice ETX-18SP',
    qty: 1,
    line: 'Powered 18-inch sub on casters, centered on the ground.',
    image:
      'https://assets.electrovoicedynacord.com/transform/2449bff3-912c-4ec3-a3a1-07ea3343aa97/EV_ETX-18SP_Front_Hero_Left?io=transform:fit,width:1000&format=webp&quality=70',
    alt: 'Electro-Voice ETX-18SP powered subwoofer, front quarter view',
    stats: [
      ['Low end', '28 Hz'],
      ['Max SPL', '135 dB'],
      ['Weight', '114.2 lb'],
    ],
    specs: [
      ['Type', 'Powered 18" subwoofer'],
      ['Frequency range (−10 dB)', '28 Hz – 180 Hz'],
      ['Frequency response (−3 dB)', '33 Hz – 150 Hz'],
      ['Maximum SPL', '135 dB peak'],
      ['Driver', 'DVX3180A 18" woofer'],
      ['Amplifier', 'Class-D, 1,800 W, FIR-Drive DSP'],
      ['Low-pass', '80, 100, 120 or 150 Hz'],
      ['Processing', 'Cardioid preset, top and sub pairing presets'],
      ['Inputs', '2 × XLR/TRS combo'],
      ['Outputs', '2 × XLR link'],
      ['Power draw', '1.6 A at 100 V, at 1/8 power'],
      ['Pole mount', 'Combo pole cup, insert and threaded'],
      ['Dimensions (H × W × D)', '22 × 27 × 31 in without casters (550 × 675 × 777 mm)'],
      ['Net weight', '114.2 lb (51.8 kg)'],
      ['Cabinet', '18 mm plywood with EVCoat, removable casters'],
    ],
    source: {
      label: 'Electro-Voice ETX-18SP',
      href: 'https://www.electrovoice.com/products/etx-18sp',
    },
  },
  {
    id: 'tops',
    role: 'Tops',
    name: 'Electro-Voice ETX-15P',
    qty: 2,
    line: 'Powered 15-inch two-way tops, one per side on stands.',
    image:
      'https://assets.electrovoicedynacord.com/transform/1267e1a0-6a48-4c2b-a952-76f54311cfec/EV_ETX-15P_Front_Hero_Left?io=transform:fit,width:1000&format=webp&quality=70',
    alt: 'Electro-Voice ETX-15P powered loudspeaker, front quarter view',
    stats: [
      ['Range', '40 Hz – 20 kHz'],
      ['Max SPL', '135 dB'],
      ['Weight', '61.1 lb each'],
    ],
    specs: [
      ['Type', '2-way powered loudspeaker'],
      ['Frequency range (−10 dB)', '40 Hz – 20 kHz'],
      ['Frequency response (−3 dB)', '48 Hz – 20 kHz'],
      ['Coverage', '90° × 60°'],
      ['Maximum SPL', '135 dB peak'],
      ['Low driver', 'SMX2150 15" woofer'],
      ['High driver', 'DH3-B 1.25" titanium compression driver'],
      ['Crossover', '1.5 kHz'],
      ['Amplifier', 'Class-D, 2,000 W, FIR-Drive DSP'],
      ['Inputs', '2 × XLR/TRS combo'],
      ['Outputs', '1 × XLR link'],
      ['Power draw', '1.6 A at 100 V, at 1/8 power'],
      ['Mounting', '8 × M10 suspension points, 35 mm pole socket'],
      ['Dimensions (H × W × D)', '27.2 × 17.0 × 17.6 in (691 × 431 × 447 mm)'],
      ['Net weight', '61.1 lb (27.7 kg)'],
      ['Cabinet', '18 mm 13-ply birch plywood with EVCoat'],
    ],
    source: {
      label: 'Electro-Voice ETX-15P',
      href: 'https://www.electrovoice.com/products/etx-15p',
    },
  },
  POWER_UNIT,
];

const QUOTE: RigLine[] = [
  { item: 'Electro-Voice ETX-18SP sub', qty: 1, each: 2099, seller: 'Sweetwater price' },
  { item: 'Electro-Voice ETX-15P top', qty: 2, each: 1699, seller: 'Guitar Center' },
];

const TOTAL = lineTotal(QUOTE);
const RIG_WEIGHT = 114.2 + 2 * 61.1;
const DRAW = 3 * 160;
const HOURS = Math.floor((CAPACITY_WH * INVERTER_FACTOR) / DRAW);
const HOURS_EXPANDED = Math.floor((EXPANDED_WH * INVERTER_FACTOR) / DRAW);

const SELLERS: RigSeller[] = [
  {
    name: 'Guitar Center Pearl City',
    kind: 'Local pickup · speakers',
    lines: [
      '1000 Kamehameha Hwy, Suite 200',
      'Pearl City, HI 96782',
      '(808) 454-0020',
      'The only Guitar Center in Hawaiʻi. It sells both models; call first to confirm stock.',
    ],
    href: 'https://www.guitarcenter.com/Electro-Voice/ETX-15P-15-2-Way-Powered-Loudspeaker-1393256930574.gc',
    cta: 'ETX-15P listing',
  },
  {
    name: 'Musician’s Friend',
    kind: 'Online · speakers',
    lines: [
      'Carries both Electro-Voice models.',
      'Free ground shipping covers the 48 contiguous states only, so expect freight to Oʻahu.',
    ],
    href: 'https://www.musiciansfriend.com/pro-audio/electro-voice-etx-18sp-18-powered-subwoofer',
    cta: 'ETX-18SP listing',
  },
  ANKER_SELLER,
];

export default function EvPage() {
  return (
    <RigPage
      title="EV"
      tagline="One 18-inch sub reaching 28 Hz, two 15-inch tops and a solar battery. An Electro-Voice ETX rig that fits in one truck."
      checked={CHECKED}
      totals={[
        ['Speakers', usd(TOTAL, false)],
        ['Sub low end', '28 Hz'],
        ['Speaker weight', `${Math.round(RIG_WEIGHT)} lb`],
        ['Runtime on battery', `~${HOURS} hr`],
      ]}
      units={UNITS}
      quote={QUOTE}
      power={POWER}
      extras={EXTRAS}
      quoteNote="Totals leave out Hawaiʻi tax, freight to Oʻahu, speaker stands, cables and covers."
      sellers={SELLERS}
      runtime={{
        body: `Electro-Voice rates each of the three speakers at 1.6 A on 100 V at 1/8 power, about ${DRAW} W combined. Against ${CAPACITY_WH.toLocaleString('en-US')} Wh, allowing about 15% for inverter loss, that is roughly ${HOURS} hours of music on one charge, or about ${HOURS_EXPANDED} hours with the ${EXPANSION_NAME} added. A 5 to 11 PM event fits on the battery alone, with about a third of the charge left.`,
        note: 'An estimate from rated figures, not a measurement. Hard bass at high volume draws more.',
      }}
      credit={`Product photos and specifications are from Electro-Voice and Anker. Prices checked ${CHECKED} and change often.`}
    />
  );
}
