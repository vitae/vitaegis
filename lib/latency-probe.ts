export type LatencyKey = 'exchange' | 'render' | 'book' | 'quote';

const KEEP = 600;
const rings: Record<LatencyKey, number[]> = { exchange: [], render: [], book: [], quote: [] };

export function recordLatency(key: LatencyKey, ms: number): void {
  if (!Number.isFinite(ms) || ms < 0 || ms > 60_000) return;
  const ring = rings[key];
  ring.push(ms);
  if (ring.length > KEEP) ring.shift();
}

export interface LatencyStats {
  n: number;
  p50: number;
  p95: number;
}

export function latencyStats(key: LatencyKey): LatencyStats | null {
  const ring = rings[key];
  if (ring.length === 0) return null;
  const sorted = [...ring].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: sorted.length, p50: Math.round(at(0.5)), p95: Math.round(at(0.95)) };
}

if (typeof window !== 'undefined') {
  (window as unknown as { kalshiLatency?: unknown }).kalshiLatency = () => ({
    exchange: latencyStats('exchange'),
    render: latencyStats('render'),
    book: latencyStats('book'),
    quote: latencyStats('quote'),
  });
}
