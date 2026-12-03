import type { IconType } from 'react-icons';
import {
  HiClock,
  HiGlobeAlt,
  HiLightningBolt,
  HiBeaker,
  HiSparkles,
  HiAcademicCap,
  HiHeart,
  HiMusicNote,
  HiTrendingUp,
  HiTruck,
  HiCurrencyDollar,
} from 'react-icons/hi';
import { FaBitcoin } from 'react-icons/fa';

/* ═══════════════════════════════════════════════════════════════════════════════
   VITAEGIS - Projects
   Single source of truth for the standalone pages surfaced under /projects
   ═══════════════════════════════════════════════════════════════════════════════ */

export interface Project {
  href: string;
  label: string;
  title: string;
  description: string;
  icon: IconType;
}

export const projects: Project[] = [
  {
    href: '/happy-hour',
    label: 'HAPPY HOUR',
    title: 'Happy Hour Hawaiʻi',
    description:
      'The finest food-first happy hours of Honolulu & Waikiki, ranked — every plate, pour and address.',
    icon: HiClock,
  },
  {
    href: '/travel',
    label: 'TRAVEL',
    title: 'Flight Radar',
    description:
      'Six sectors out of Honolulu, ranked nearest to farthest. Pick a sector to light its routes.',
    icon: HiGlobeAlt,
  },
  {
    href: '/run',
    label: 'RUN',
    title: 'Run · Diamond Head',
    description:
      'Six running routes from Kaimana Beach, shortest to longest, with the marathon course for December.',
    icon: HiLightningBolt,
  },
  {
    href: '/keycrate',
    label: 'KEYCRATE',
    title: 'KeyCrate',
    description:
      'Harmonic set builder for a rekordbox library: Camelot wheel, in-key suggestions, exports.',
    icon: HiMusicNote,
  },
  {
    href: '/stocks',
    label: 'STOCKS',
    title: 'Wealth Board',
    description:
      'Paper portfolios of $10,000, $5,000 and $1,000 marked to live Nasdaq prices, and the wider market ranked by move.',
    icon: HiTrendingUp,
  },
  {
    href: '/crypto',
    label: 'CRYPTO',
    title: 'Bitcoin Board',
    description:
      'Live Bitcoin from Chainlink, daily to yearly returns, a bull-or-bear trend read and the top gainers.',
    icon: HiCurrencyDollar,
  },
  {
    href: '/bitcoin',
    label: 'BITCOIN',
    title: 'Bitcoin',
    description:
      'Primary sources from the 2008 whitepaper up, the protocol broken down section by section, with a live halving-cycle clock.',
    icon: FaBitcoin,
  },
  {
    href: '/ubereats',
    label: 'UBER EATS',
    title: 'Uber Eats on a Onewheel',
    description:
      'The GLITCH playbook: acceptance rules, Pro tiers, Quests and Boost for Waikiki delivery on a board.',
    icon: HiTruck,
  },
  {
    href: '/vitamins',
    label: 'VITAMINS',
    title: 'Daily Stack',
    description: 'Twelve supplements ranked by evidence, with benefits, dosage, and timing.',
    icon: HiBeaker,
  },
  {
    href: '/mitochondria',
    label: 'MITOCHONDRIA',
    title: 'Mitochondria',
    description: 'How cells make ATP, and every supplement with evidence for more energy.',
    icon: HiLightningBolt,
  },
  {
    href: '/proverbs',
    label: 'PROVERBS',
    title: 'Proverbs & Oracle',
    description: 'A living archive of Zen, Stoic, Taoist and Kundalini wisdom — ask the Oracle.',
    icon: HiSparkles,
  },
  {
    href: '/classes',
    label: 'CLASSES',
    title: 'Meditation Mondays',
    description: 'Sunset sessions every Monday. Ancient wisdom meets modern science.',
    icon: HiAcademicCap,
  },
  {
    href: '/movement',
    label: 'MOVEMENT',
    title: 'Support the Movement',
    description: 'Back the Center for Inner Peace and keep the practice alive.',
    icon: HiHeart,
  },
];
