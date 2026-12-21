import { describe, expect, it } from 'vitest';
import {
  indexVolPerSec,
  projectStrike,
  STRIKE_FLOOR,
  STRIKE_Z,
  strikeSummary,
} from './kalshirust-strike';

const prints = (moves: number[]) => {
  let p = 90_000;
  return moves.map((m, i) => ({ t: i * 1000, p: (p += m) }));
};

describe('indexVolPerSec', () => {
  it('reads the rms one-second move', () => {
    const v = indexVolPerSec(prints(Array.from({ length: 40 }, (_, i) => (i % 2 ? 2 : -2))));
    expect(v).toBeCloseTo(2, 5);
  });

  it('needs enough prints', () => {
    expect(indexVolPerSec(prints([1, 2, 3]))).toBeNull();
  });
});

describe('projectStrike', () => {
  const base = { anchor: 90_123.456, volPerSec: 2, boundaryMs: 900_000 };

  it('rounds to cents and widens with the time left', () => {
    const far = projectStrike({ ...base, nowMs: 900_000 - 400_000 })!;
    const near = projectStrike({ ...base, nowMs: 900_000 - 10_000 })!;
    expect(far.mid).toBe(90_123.46);
    expect(far.sigma).toBeGreaterThan(near.sigma);
    expect(far.hi - far.lo).toBeCloseTo(2 * STRIKE_Z * far.sigma, 6);
  });

  it('keeps the feed floor at the boundary', () => {
    const at = projectStrike({ ...base, nowMs: 900_000 })!;
    expect(at.sigma).toBeCloseTo(STRIKE_FLOOR, 6);
    expect(at.secsLeft).toBe(0);
  });

  it('has no projection without an anchor or volatility', () => {
    expect(projectStrike({ ...base, anchor: null, nowMs: 0 })).toBeNull();
    expect(projectStrike({ ...base, volPerSec: null, nowMs: 0 })).toBeNull();
  });
});

describe('strikeSummary', () => {
  it('reports bias, mean miss and band coverage', () => {
    const s = strikeSummary([
      { projected: 101, official: 100, sigma: 1 },
      { projected: 98, official: 100, sigma: 1 },
    ])!;
    expect(s.bias).toBeCloseTo(-0.5);
    expect(s.meanAbs).toBeCloseTo(1.5);
    expect(s.coverage).toBe(0.5);
  });

  it('is null with no rows', () => {
    expect(strikeSummary([])).toBeNull();
  });
});
