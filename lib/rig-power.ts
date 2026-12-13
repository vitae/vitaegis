import type { RigExtra, RigSeller, RigUnit } from '@/components/RigPage';

export const CHECKED = 'December 12, 2026';

export const POWER_NAME = 'Anker SOLIX S5000';
export const CAPACITY_WH = 5024;
export const EXPANSION_NAME = 'BP5000';
export const EXPANDED_WH = CAPACITY_WH * 2;
export const INVERTER_FACTOR = 0.85;

export const POWER_UNIT: RigUnit = {
  id: 'power',
  role: 'Off-grid power',
  name: POWER_NAME,
  qty: 1,
  line: 'Anker’s newest big battery: 5 kWh on wheels at 97 lb, recharged from solar.',
  image:
    'https://cdn.shopify.com/s/files/1/0854/3820/2186/files/AS510_bd97c5d7-923e-4529-9c3e-63a13fb87726_1000x.png?v=1793079810',
  alt: 'Anker SOLIX S5000 portable power station',
  stats: [
    ['Capacity', '5,024 Wh'],
    ['Solar in', '3,000 W'],
    ['Weight', '97 lb'],
  ],
  specs: [
    ['Capacity', '5,024 Wh'],
    ['Battery', '314 Ah LFP cells, up to 10,000 cycles'],
    ['AC output', '4,500 W, 8,000 W peak, 120 V or 240 V'],
    ['Household outlets', '4 × NEMA 5-20R, 2,400 W max each'],
    ['Other outlets', 'L14-30R, TT-30R, USB-C 100 W, USB-C, USB-A'],
    ['Solar input', '11–60 V up to 1,000 W, plus 16–165 V up to 2,000 W'],
    ['Idle draw', '8.8 W with 120 V output on'],
    ['Expansion', 'Up to 5 × BP5000 batteries, 30 kWh'],
    ['Dimensions', '10.6 × 22.0 × 15.2 in'],
    ['Net weight', '97 lb'],
    ['Warranty', '5 years'],
  ],
  source: {
    label: 'Anker SOLIX S5000',
    href: 'https://www.ankersolix.com/products/s5000-portable-power-station',
  },
};

export const POWER_PRICE = 3599.99;

export const EXTRAS: RigExtra[] = [
  {
    item: 'Anker SOLIX PS400 solar panel',
    note: '400 W bifacial folding panel · 22 lb · IP68 · recent sale price',
    qty: 2,
    each: 599.99,
  },
  {
    item: 'Anker SOLIX BP5000 expansion battery',
    note: 'Adds 5,024 Wh · about 83 lb · price through December 31',
    qty: 1,
    each: 2499.99,
  },
];

export const POWER = {
  item: POWER_NAME,
  note: 'Anker list price · has sold for $2,499.99 on sale',
  estimate: POWER_PRICE,
};

export const ANKER_SELLER: RigSeller = {
  name: 'Anker SOLIX',
  kind: 'Online · power',
  lines: [
    `Sold direct. On ${CHECKED} Anker said new S5000 orders ship in 14 to 15 weeks.`,
    'Confirm shipping to Hawaiʻi before ordering: large lithium batteries ship ground.',
  ],
  href: 'https://www.ankersolix.com/products/s5000-portable-power-station',
  cta: 'S5000 listing',
};
