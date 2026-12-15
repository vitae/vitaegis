import type { Metadata } from 'next';
import Hud from './Hud';

const DESCRIPTION =
  'The Vitaegis IBKR options bot, live: a Rust engine trading defined-risk calls and puts on an IBKR paper account, every call it judges, why it said no, and what the research layer is learning about stocks and crypto.';

export const metadata: Metadata = {
  title: 'IBKR | VITAEGIS',
  description: DESCRIPTION,
  openGraph: { title: 'IBKR | VITAEGIS', description: DESCRIPTION, type: 'website' },
};

export default function IbkrPage() {
  return <Hud />;
}
