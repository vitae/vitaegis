import type { Metadata } from 'next';
import Hud from './Hud';

const DESCRIPTION =
  'The Vitaegis Rust bot on Kalshi’s 15-minute Bitcoin markets, live: the paper balance, win rate and profit, the gap rule’s read of the window now, and the chart model against the market.';

export const metadata: Metadata = {
  title: 'KALSHIRUST | VITAEGIS',
  description: DESCRIPTION,
  openGraph: { title: 'KALSHIRUST | VITAEGIS', description: DESCRIPTION, type: 'website' },
};

export default function KalshirustPage() {
  return <Hud />;
}
