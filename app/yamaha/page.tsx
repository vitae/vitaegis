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

const title = 'Yamaha Festival Rig | VITAEGIS';
const description =
  'One Yamaha DXS18XLF sub, two DZR15 tops and an Anker SOLIX S5000: specs, price quote and where to buy on Oʻahu.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/yamaha' },
  openGraph: { title, description, type: 'website' },
};

const UNITS: RigUnit[] = [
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
  POWER_UNIT,
];

const QUOTE: RigLine[] = [
  { item: 'Yamaha DXS18XLF sub', qty: 1, each: 1739.99, seller: 'Guitar Center' },
  { item: 'Yamaha DZR15 top', qty: 2, each: 1330.24, was: 1564.99, seller: 'Guitar Center' },
];

const SALE = lineTotal(QUOTE);
const REGULAR = QUOTE.reduce((n, l) => n + (l.was ?? l.each) * l.qty, 0);
const RIG_WEIGHT = 107.8 + 2 * 55.6;
const DRAW = 180 + 2 * 150;
const IDLE = 40 + 2 * 45;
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
  ANKER_SELLER,
];

export default function YamahaPage() {
  return (
    <RigPage
      title="Yamaha"
      tagline="One 18-inch sub, two 15-inch tops and a solar battery. A festival rig for about 100 people that fits in one truck."
      checked={CHECKED}
      totals={[
        ['Speakers, sale', usd(SALE, false)],
        ['Speakers, regular', usd(REGULAR, false)],
        ['Speaker weight', `${Math.round(RIG_WEIGHT)} lb`],
        ['Runtime on battery', `~${HOURS} hr`],
      ]}
      units={UNITS}
      quote={QUOTE}
      power={POWER}
      extras={EXTRAS}
      quoteNote={`At regular price the speakers come to ${usd(REGULAR)}. Totals leave out Hawaiʻi tax, freight to Oʻahu, speaker stands, cables and covers.`}
      sellers={SELLERS}
      runtime={{
        body: `Yamaha rates the three speakers at ${DRAW} W combined at 1/8 power and ${IDLE} W idle. Against ${CAPACITY_WH.toLocaleString('en-US')} Wh, allowing about 15% for inverter loss, that is roughly ${HOURS} hours of music on one charge, or about ${HOURS_EXPANDED} hours with the ${EXPANSION_NAME} added. Two PS400 panels are rated at 800 W together, more than the rig draws at that level, so in strong sun the battery can hold its charge while the music plays.`,
        note: 'An estimate from rated figures, not a measurement. Hard bass at high volume draws more.',
      }}
      credit={`Product photos and specifications are from Yamaha and Anker. Prices checked ${CHECKED} and change often.`}
    />
  );
}
