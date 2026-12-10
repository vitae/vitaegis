export type Kind = 'released' | 'vip' | 'unreleased' | 'id';

export type Track = { t: string; kind: Kind; n?: string; k?: string };

export type FavoriteSet = {
  code: string;
  event: string;
  night: string;
  type: string;
  date: string;
  venue: string;
  source: string;
  read: string;
  tracks: Track[];
};

const r = (t: string, n: string, k?: string): Track => ({ t, kind: 'released', n, k });
const v = (t: string, n?: string): Track => ({ t, kind: 'vip', n });
const u = (t: string, n?: string, k?: string): Track => ({ t, kind: 'unreleased', n, k });
const id = (t: string, n?: string): Track => ({ t, kind: 'id', n });

export const FAVORITES: FavoriteSet[] = [
  {
    code: 'ORION24·N3',
    event: 'Tipper & Friends: The Orion Amphitheater 2024',
    night: 'Night 3',
    type: 'Ambient Journey',
    date: 'Sun, Sep 1, 2024',
    venue: 'The Orion Amphitheater, Huntsville, AL',
    source: 'https://www.nunu.tips/shows/ORION2024_AMBIENT_JOURNEY',
    read: 'The VIP showcase. Nine of twenty-one lines are reworked versions of catalog tracks and only six are on a record.',
    tracks: [
      r('Tweak Sauce', 'Intro · Autonomous Addicts (2005)'),
      u('Neverywhere'),
      u('Endless Desert?', 'NuNu'),
      v('Fallow VIP'),
      v('Virga VIP'),
      v('Ever Decreasing Circles VIP'),
      v('Sahra VIP'),
      u('“25mins” ID', 'Played at CoSM'),
      id('ID'),
      r('Gratis', 'Forward Escape (2014)'),
      v('Adrift for Days VIP?', 'NuNu'),
      u('Mr. Bill Collab'),
      r('Mr. Bill & Tipper – Burton Pigmentation?', 'Mr. Melanzana (2025)'),
      v('Baleen VIP'),
      v('Homage Sliders VIP'),
      v('Cloaked VIP'),
      r('Scaffolder', 'Cloaked (2026)'),
      r('Life Raft For A Death Trip', 'Forward Escape (2014)'),
      u('Ancient Alien Jungle Party', 'First heard at Envision ’20'),
      r('Bumblebee Tuna?', 'NuNu · 25 (2026)'),
      v('Goldilocks Zone (’23/’24 version)'),
    ],
  },
  {
    code: 'ORION25·N3',
    event: 'The Orion Amphitheater 2025',
    night: 'Night 3',
    type: 'Ambient Journey',
    date: 'Sun, Aug 31, 2025',
    venue: 'The Orion Amphitheater, Huntsville, AL',
    source: 'https://www.nunu.tips/shows/ORION2025_AMBIENT_JOURNEY',
    read: 'The career retrospective. Thirty-five lines reaching back to Holding Pattern (2001) and Surrounded (2003), with callbacks to Kings ’18, NOLA ’20 and Pisgah.',
    tracks: [
      r('Dead Soon', 'Broken Soul Jamboree (2010)'),
      id('ID?', 'NuNu?'),
      r('Oi Oi Spit', 'Jettison Mind Hatch (2019)'),
      u('ID? Harp Strum?', 'NuNu?'),
      r('Reality Harshness Defender', 'Broken Soul Jamboree (2010)'),
      r('Hourglass Infringement', 'Broken Soul Jamboree (2010)'),
      r('Everything Is Everywhere', 'The Seamless Unspeakable Something (2006)'),
      v('Odd from Every Angle VIP', 'NuNu?'),
      r('Over the Coals', 'Surrounded (2003)'),
      u('Kings ’18 NuNu / Nola ’20 Opener', undefined, 'kings18 nola20 opener'),
      u('Nola 2020 Night 3 NuNu'),
      r('Trenched', 'Fathoms EP (2015)'),
      r('Rip Cord', 'Forward Escape (2014)'),
      r('Green Flash?', 'NuNu · Cloaked (2026)'),
      r('Tear Strips Off', 'Surrounded (2003)'),
      r('Tip Hop', 'Holding Pattern (2001)'),
      u('Cycleswithin x Paperthinreality'),
      u('Bionic Melon'),
      v('Big Question Small Head VIP'),
      v('Sponge Mallet VIP'),
      r('Spun Cookie', 'The Seamless Unspeakable Something (2006)'),
      u('Apex of the Vortex tease', 'Sonic Bloom ’14'),
      id('ID?', 'NuNu?'),
      u('E.L.F. Gabriel – Bindmender (Tipper Remix)'),
      r('Outside Inside Out', 'The Seamless Unspeakable Something (2006)'),
      u('ID', 'Played at TnF ’19 Day 3'),
      u('“Tipper Remix” ID', 'Pisgah NuNu'),
      v('Class 5 Roaming Vapour VIP'),
      u('Orpheum ’18 Downtempo NuNu?'),
      r('Uptrick', 'Insolito (2021)'),
      u('ID', 'Last played at 4321, post eclipse'),
      v('Cloaked VIP'),
      r('Exit Chapel Perilous', 'Jettison Mind Hatch (2019)'),
      v('Ever Decreasing Circles VIP'),
      r('Sayonara', 'Jettison Mind Hatch (2019)'),
    ],
  },
  {
    code: 'RRX25·DOWN',
    event: 'Red Rocks 2025 ‘Finale Show’',
    night: 'Night 2',
    type: 'Downtempo',
    date: 'Sun, Sep 21, 2025',
    venue: 'Red Rocks Amphitheatre, Morrison, CO',
    source: 'https://www.nunu.tips/shows/RR2025_FINALE_N2_DOWNTEMPO',
    read: 'The farewell. No new material at all: seven VIPs, thirteen tracks carried over from the Gorge twilight set, and a closing run of six released tracks ending on Holding Pattern and Broken Soul Jamboree.',
    tracks: [
      v('The Re-Up VIP'),
      v('Vection VIP'),
      v('Whomi VIP'),
      u('bweb bweb bweb bweb bweb'),
      v('Permatemp VIP'),
      u('ID [Resonance ’21 Sunrise NuNu]'),
      r('Scaffolder', 'Cloaked (2026)'),
      u('ID [TnF ’22 Downtempo Opener] VIP'),
      r('Meadow Foam', 'Cloaked (2026)'),
      v('Ambergris VIP'),
      r('Lumpy Haggis', 'Bubble Control (2011)'),
      v('Daved & Confused VIP'),
      v('SinBanshee VIP'),
      u('“Daybreak” / “Parlor Shop” ID VIP'),
      r('Cuckoo', 'Broken Soul Jamboree (2010)'),
      r('Sorus', 'Fathoms EP (2015)'),
      r('Pono', 'Cloaked (2026)'),
      r('Magpies', 'Cloaked (2026)'),
      r('Minimal Thoughts Of Reason', 'Holding Pattern (2001)'),
      r('Neuron Huskie', 'Broken Soul Jamboree (2010)'),
    ],
  },
  {
    code: 'GORGE25·TWILIGHT',
    event: 'Tipper & Friends: The Gorge 2025',
    night: 'Night 2',
    type: 'Downtempo · Twilight',
    date: 'Sat, Jul 5, 2025',
    venue: 'The Gorge Amphitheatre, George, WA',
    source: 'https://www.nunu.tips/shows/GORGE2025_TWILIGHT_DOWNTEMPO',
    read: 'The Cloaked preview. Nine tracks from the 2026 album played a year early, and the blueprint for the Red Rocks finale eleven weeks later.',
    tracks: [
      r('Tweak Sauce', 'Intro · Autonomous Addicts (2005)'),
      r('Goldilocks Zone', 'Cloaked (2026)'),
      v('Gulch VIP'),
      u('Egyptian Tea Time ID'),
      v('Vection VIP'),
      r('Exit Chapel Perilous', 'Jettison Mind Hatch (2019)'),
      v('Rare & Plentiful VIP'),
      v('Whomi VIP'),
      u('bweb bweb bweb bweb bweb'),
      u('ID [Resonance ’21 Sunrise NuNu]'),
      v('Permatemp VIP'),
      r('Kites Couldn’t Even', 'Cloaked (2026)'),
      u('Lorenzo Senni – Canone Infinito (Tipper Remix) VIP?', 'NuNu'),
      u('Fire the Lasers ID'),
      id('ID', 'NuNu?'),
      r('Preparations For Departure', 'Cloaked (2026)'),
      u('ID [TnF ’22 Downtempo Opener] VIP'),
      v('Mason VIP'),
      r('Meadow Foam?', 'NuNu · Cloaked (2026)'),
      r('Scaffolder', 'Cloaked (2026)'),
      r('Wookstock', 'Cloaked (2026)'),
      v('Uptrick VIP'),
      u('“Daybreak” / “Parlor Shop” ID VIP'),
      v('SinBanshee VIP'),
      r('Pono', 'Cloaked (2026)'),
      r('Sorus', 'Fathoms EP (2015)'),
      r('Magpies?', 'NuNu · Cloaked (2026)'),
      r('Little Peeks', 'Cloaked (2026)'),
    ],
  },
  {
    code: 'NOLA20·N3',
    event: 'NOLA 2020',
    night: 'Night 3',
    type: 'Ambient',
    date: 'Sun, Jan 5, 2020',
    venue: 'Saenger Theatre, New Orleans, LA',
    source:
      'https://www.nunu.tips/shows/NICK_20200105_NOLA_SAENGER_WITH_SINGER_AV_SET_AMBIENT_SET_SOUNDB',
    read: 'The deepest and least documented. Fourteen lines, four still unidentified, and only the last two ever released. Its opener returns at Orion 2025.',
    tracks: [
      u('Kings ’18 NuNu / Nola ’20', 'Opener', 'kings18 nola20 opener'),
      id('ID'),
      v('Sahra VIP'),
      id('ID'),
      v('Fallow VIP'),
      u('Shelled (ambient)'),
      v('Baleen (ambient VIP?)'),
      id('ID'),
      v('Exit Chapel Perilous (Ambient VIP)'),
      id('ID'),
      u('ambient synth bass'),
      u('robot tinkering away'),
      r('Deep Sixing', 'Fathoms EP (2015)'),
      r('Virga', 'Flunked (2017) · audience tape hears Forty Winks here instead'),
    ],
  },
];

const key = (tr: Track) =>
  tr.k ??
  tr.t
    .toLowerCase()
    .replace(/\s*\(.*?\)/g, '')
    .replace(/\bvip\b/g, '')
    .replace(/[?“”"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export type Thread = { title: string; codes: string[] };

export function threads(sets: FavoriteSet[]): Thread[] {
  const map = new Map<string, Thread>();
  for (const set of sets) {
    for (const tr of set.tracks) {
      if (tr.kind === 'id') continue;
      const k = key(tr);
      if (k === 'id') continue;
      const hit = map.get(k);
      if (!hit) map.set(k, { title: tr.t.replace(/\s*\(.*?\)|\s*VIP\??$|\?$/g, ''), codes: [set.code] });
      else if (!hit.codes.includes(set.code)) hit.codes.push(set.code);
    }
  }
  return [...map.values()]
    .filter((x) => x.codes.length > 1)
    .sort((a, b) => b.codes.length - a.codes.length || a.title.localeCompare(b.title));
}

export function count(set: FavoriteSet, kind: Kind) {
  return set.tracks.filter((tr) => tr.kind === kind).length;
}
