import type { Metadata } from 'next';
import Board from '../Board';

export const metadata: Metadata = {
  title: 'KALSHIRUST CLASSIC | VITAEGIS',
  description:
    'Every panel of the earlier Kalshirust HUD: pattern lab, comeback, Hermes, research and more.',
  robots: { index: false },
};

export default function KalshirustClassicPage() {
  return <Board />;
}
