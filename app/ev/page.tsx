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
  'One Electro-Voice ETX-18SP sub, two ETX-12P tops and an Anker SOLIX S5000: specs, price quote and where to buy on Oʻahu.';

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
    name: 'Electro-Voice ETX-12P',
    qty: 2,
    line: 'Powered 12-inch two-way tops, one per side on stands.',
    image:
      'https://assets.electrovoicedynacord.com/transform/bd6dc869-b8ab-413f-b4d5-f730eb32cc1b/EV_ETX-12P_Front_Hero_Left?io=transform:fit,width:1000&format=webp&quality=70',
    alt: 'Electro-Voice ETX-12P powered loudspeaker, front quarter view',
    stats: [
      ['Range', '43 Hz – 20 kHz'],
      ['Max SPL', '135 dB'],
      ['Weight', '52 lb each'],
    ],
    specs: [
      ['Type', '2-way powered loudspeaker'],
      ['Frequency range (−10 dB)', '43 Hz – 20 kHz'],
      ['Frequency response (−3 dB)', '55 Hz – 20 kHz'],
      ['Coverage', '90° × 60°'],
      ['Maximum SPL', '135 dB peak'],
      ['Low driver', 'SMX2120 12" woofer'],
      ['High driver', 'DH3-B 1.25" titanium compression driver'],
      ['Crossover', '1.6 kHz'],
      ['Amplifier', 'Class-D, 2,000 W, FIR-Drive DSP'],
      ['Inputs', '2 × XLR/TRS combo'],
      ['Outputs', '1 × XLR link'],
      ['Power draw', '1.6 A at 100 V, at 1/8 power'],
      ['Rigging', '8 × M10 suspension points'],
      ['Dimensions (H × W × D)', '24 × 15 × 16 in (613 × 381 × 400 mm)'],
      ['Net weight', '52.0 lb (23.6 kg)'],
      ['Cabinet', '18 mm plywood with EVCoat'],
    ],
    source: {
      label: 'Electro-Voice ETX-12P',
      href: 'https://www.electrovoice.com/products/etx-12p',
    },
  },
  POWER_UNIT,
];

const QUOTE: RigLine[] = [
  { item: 'Electro-Voice ETX-18SP sub', qty: 1, each: 2099, seller: 'Sweetwater price' },
  { item: 'Electro-Voice ETX-12P top', qty: 2, each: 1599, seller: 'Musician’s Friend' },
];

const TOTAL = lineTotal(QUOTE);
const RIG_WEIGHT = 114.2 + 2 * 52;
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
    href: 'https://www.guitarcenter.com/Electro-Voice/ETX-18SP-18-Powered-Subwoofer.gc',
    cta: 'ETX-18SP listing',
  },
  {
    name: 'Musician’s Friend',
    kind: 'Online · speakers',
    lines: [
      'Carries both Electro-Voice models.',
      'Free ground shipping covers the 48 contiguous states only, so expect freight to Oʻahu.',
    ],
    href: 'https://www.musiciansfriend.com/pro-audio/electro-voice-etx-12p-12-two-way-powered-loudspeaker',
    cta: 'ETX-12P listing',
  },
  ANKER_SELLER,
];

export default function EvPage() {
  return (
    <RigPage
      title="EV"
      tagline="One 18-inch sub reaching 28 Hz, two 12-inch tops and a solar battery. An Electro-Voice ETX rig that fits in one truck."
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
