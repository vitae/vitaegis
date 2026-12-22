import { describe, expect, it } from 'vitest';
import { authDecision, bitrateKbps, mask, resolveTargets, viewersFrom } from './targets.mjs';

describe('relay targets', () => {
  it('turns on only platforms that have what they need', () => {
    const t = resolveTargets({
      YOUTUBE_STREAM_KEY: 'abc-123',
      KICK_STREAM_KEY: 'k',
      TWITCH_STREAM_KEY: 'x',
      TWITCH_ENABLED: 'false',
    });
    const by = Object.fromEntries(t.map((x) => [x.name, x]));
    expect(by.youtube.enabled).toBe(true);
    expect(by.youtube.output).toBe('rtmp://a.rtmp.youtube.com/live2/abc-123');
    expect(by.kick.enabled).toBe(false);
    expect(by.kick.reason).toMatch(/KICK_RTMP_URL/);
    expect(by.twitch.reason).toBe('disabled');
    expect(by.tiktok.enabled).toBe(false);
  });

  it('never leaks a stream key in error text', () => {
    const t = resolveTargets({ YOUTUBE_STREAM_KEY: 'super-secret-key' });
    expect(mask('failed rtmp://a.rtmp.youtube.com/live2/super-secret-key', t)).not.toContain(
      'super-secret-key',
    );
  });

  it('only lets the key holder publish, and anyone watch', () => {
    expect(authDecision({ action: 'publish', path: 'live', query: 'key=s3cret' }, 's3cret')).toBe(
      true,
    );
    expect(authDecision({ action: 'publish', path: 'live', query: 'key=nope' }, 's3cret')).toBe(
      false,
    );
    expect(authDecision({ action: 'publish', path: 'live', query: '' }, '')).toBe(false);
    expect(authDecision({ action: 'publish', path: 'other', query: 'key=s3cret' }, 's3cret')).toBe(
      false,
    );
    expect(authDecision({ action: 'read', path: 'live', ip: '8.8.8.8' }, 'x')).toBe(true);
    expect(authDecision({ action: 'api', ip: '8.8.8.8' }, 'x')).toBe(false);
    expect(authDecision({ action: 'api', ip: '172.18.0.4' }, 'x')).toBe(true);
  });

  it('estimates bitrate and viewers', () => {
    expect(bitrateKbps(0, 0, 750_000, 1000)).toBe(6000);
    expect(bitrateKbps(null, 0, 5, 10)).toBe(0);
    expect(
      viewersFrom([{ type: 'rtspSession' }, { type: 'webRTCSession' }, { type: 'hlsMuxer' }]),
    ).toBe(2);
  });
});
