import type { Metadata } from 'next';
import Overlay from './Overlay';

export const metadata: Metadata = {
  title: 'LIVE overlay | VITAEGIS',
  robots: { index: false, follow: false },
};

export default function OverlayPage() {
  return <Overlay />;
}
