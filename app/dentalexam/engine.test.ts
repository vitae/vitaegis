import { describe, expect, it } from 'vitest';
import { DEFAULTS, buildTooth, cleanParams, measurePrep, scoreRestoration } from './engine';

const tooth = buildTooth(60);

describe('dental exam engine', () => {
  it('leaves untouched enamel at near-zero deviation', () => {
    let worst = 0;
    for (let k = 0; k < tooth.count; k++)
      if (tooth.inside[k] === 0) worst = Math.max(worst, Math.abs(tooth.dev[k]));
    expect(worst).toBeLessThan(0.02);
  });

  it('measures a preparation inside the usual depth and width limits', () => {
    const m = measurePrep(tooth);
    expect(m.depth).toBeGreaterThan(1);
    expect(m.depth).toBeLessThan(3);
    expect(m.width).toBeGreaterThan(1);
    expect(m.width).toBeLessThan(2.2);
  });

  it('scores higher as the tolerance loosens', () => {
    const strict = scoreRestoration(tooth, { ...DEFAULTS, tol: 0.1 });
    const loose = scoreRestoration(tooth, { ...DEFAULTS, tol: 0.5 });
    expect(loose.total).toBeGreaterThan(strict.total);
    expect(loose.surface).toBeGreaterThan(strict.surface);
  });

  it('fails on an auto-fail limit even when the score passes', () => {
    const s = scoreRestoration(tooth, { ...DEFAULTS, tol: 0.5, pass: 10, failOver: 0.2 });
    expect(s.total).toBeGreaterThan(10);
    expect(s.autoFail.length).toBeGreaterThan(0);
    expect(s.pass).toBe(false);
  });

  it('cleans saved parameters', () => {
    expect(cleanParams(null)).toEqual(DEFAULTS);
    expect(cleanParams({ tol: 9, pass: 'x' })).toEqual({ ...DEFAULTS, tol: 1 });
  });
});
