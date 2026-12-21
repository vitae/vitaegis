import { describe, expect, it } from 'vitest';
import { parseTvBody } from './tradingview-alert';

describe('parseTvBody', () => {
  it('reads a full alert and splits off the secret', () => {
    const { secret, alert } = parseTvBody(
      '{"secret":"s","signal":"level break","side":"UP","symbol":"COINBASE:BTCUSD","price":"97123.5","note":"hi"}',
    );
    expect(secret).toBe('s');
    expect(alert).toMatchObject({ signal: 'level break', side: 'up', symbol: 'COINBASE:BTCUSD', price: 97123.5, note: 'hi' });
    expect(alert?.raw).not.toHaveProperty('secret');
  });
  it('defaults missing fields', () => {
    const { alert } = parseTvBody('{"secret":"s","side":"sideways"}');
    expect(alert).toMatchObject({ signal: 'alert', side: null, symbol: null, price: null });
  });
  it('rejects non-JSON and non-objects', () => {
    expect(parseTvBody('hello').alert).toBeNull();
    expect(parseTvBody('[1]').alert).toBeNull();
  });
});
