import type { RigExtra, RigSeller, RigUnit } from '@/components/RigPage';

export const CHECKED = 'December 12, 2026';

export const POWER_UNIT: RigUnit = {
  id: 'power',
  role: 'Off-grid power',
  name: 'Anker SOLIX F3800 Plus',
  qty: 1,
  line: 'The top of Anker’s F series: a wheeled 3.84 kWh battery that recharges from solar.',
  image: 'https://cdn.shopify.com/s/files/1/0854/3820/2186/files/A1790P-_1_1000x.png?v=1741603455',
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
};

export const POWER_ESTIMATE = 2600;

export const EXTRAS: RigExtra[] = [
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

export const POWER = {
  item: 'Anker SOLIX F3800 Plus',
  note: 'Estimate · sold out at Anker, no live price',
  estimate: POWER_ESTIMATE,
};

export const ANKER_SELLER: RigSeller = {
  name: 'Anker SOLIX',
  kind: 'Online · power',
  lines: [
    `Sold direct. The F3800 Plus showed as sold out on ${CHECKED}.`,
    'Confirm shipping to Hawaiʻi before ordering: large lithium batteries ship ground.',
  ],
  href: 'https://www.ankersolix.com/products/f3800-plus',
  cta: 'F3800 Plus listing',
};
