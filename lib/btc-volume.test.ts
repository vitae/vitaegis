import { describe, expect, it } from 'vitest';
import { bucketVolume, volumeLevel } from './btc-volume';

describe('bucketVolume', () => {
  it('sums candles into buckets and keeps empty ones', () => {
    const candles = [
      [0, 1, 2, 1, 2, 3],
      [300, 1, 2, 1, 2, 4],
      [900, 1, 2, 1, 2, 5],
    ];
    const bars = bucketVolume(candles, 600, 0, 1200);
    expect(bars).toEqual([
      { t: 0, volume: 7 },
      { t: 600, volume: 5 },
      { t: 1200, volume: 0 },
    ]);
  });
});

describe('volumeLevel', () => {
  it('ranks the last finished bar', () => {
    const bars = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0].map((volume, t) => ({ t, volume }));
    expect(volumeLevel(bars)?.level).toBe('high');
    const low = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((volume, t) => ({ t, volume }));
    expect(volumeLevel(low)?.level).toBe('low');
    expect(volumeLevel(low.slice(0, 3))).toBeNull();
  });
});
