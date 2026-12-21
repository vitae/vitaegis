import type { Metadata } from 'next';
import SystemMap from './SystemMap';

const DESCRIPTION =
  'How the Vitaegis Kalshi Bitcoin system connects: the Windows PC, Claude Code, Gemini, Tailscale, GitHub, the bot server, the separate Hermes server, the exchange feeds, Kalshi, Supabase and the Vercel HUD.';

export const metadata: Metadata = {
  title: 'SYSTEM MAP | KALSHIRUST | VITAEGIS',
  description: DESCRIPTION,
  openGraph: { title: 'SYSTEM MAP | KALSHIRUST | VITAEGIS', description: DESCRIPTION, type: 'website' },
};

export const revalidate = 300;

export default function SystemPage() {
  return <SystemMap />;
}
