import type { Metadata } from 'next';
import LiveHub from './LiveHub';

const DESCRIPTION =
  'VITAEGIS LIVE: the stream, an interactive chatroom, polls and tips that boost your vote.';

export const metadata: Metadata = {
  title: 'LIVE | VITAEGIS',
  description: DESCRIPTION,
  openGraph: { title: 'LIVE | VITAEGIS', description: DESCRIPTION, type: 'website' },
};

export default function LivePage() {
  return <LiveHub themed />;
}
