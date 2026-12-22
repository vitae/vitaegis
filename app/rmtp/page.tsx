import type { Metadata } from 'next';
import LiveHub from '../live/LiveHub';

const DESCRIPTION =
  'VITAEGIS RMTP: the live stream, an interactive chatroom, polls and tips. Open to anyone with the link.';

export const metadata: Metadata = {
  title: 'RMTP live | VITAEGIS',
  description: DESCRIPTION,
  openGraph: { title: 'RMTP live | VITAEGIS', description: DESCRIPTION, type: 'website' },
};

export default function RmtpPage() {
  return <LiveHub themed />;
}
