import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('GET /api/kalshirust/index', () => {
  it('shares one feed read between tabs for half a second, and does not keep a failure', async () => {
    vi.useFakeTimers();
    let ok = false;
    const read = vi.fn(async () =>
      ok
        ? Response.json({ timeseries_adjusted: [1, 2], timeseries: [1.5], maturity_ts_ms: 9000 })
        : new Response('', { status: 503 }),
    );
    vi.stubGlobal('fetch', read);
    expect((await GET()).status).toBe(502);
    ok = true;
    const answers = await Promise.all([GET(), GET(), GET()]);
    expect(await answers[2].json()).toEqual({ asOf: 9000, prints: [1, 2], avg: 1.5 });
    await GET();
    expect(read).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(500);
    await GET();
    expect(read).toHaveBeenCalledTimes(3);
  });
});
