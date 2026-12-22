'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './live.module.css';

type Mode = 'connecting' | 'webrtc' | 'hls' | 'offline';

const BASE = (process.env.NEXT_PUBLIC_STREAM_BASE_URL ?? '').replace(/\/$/, '');

async function whep(video: HTMLVideoElement): Promise<RTCPeerConnection> {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  pc.addTransceiver('video', { direction: 'recvonly' });
  pc.addTransceiver('audio', { direction: 'recvonly' });
  const stream = new MediaStream();
  pc.ontrack = (e) => {
    stream.addTrack(e.track);
    video.srcObject = stream;
  };
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise<void>((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const t = setTimeout(resolve, 2000);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t);
        resolve();
      }
    };
  });
  const res = await fetch(`${BASE}/rtc/live/whep`, {
    method: 'POST',
    headers: { 'content-type': 'application/sdp' },
    body: pc.localDescription!.sdp,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    pc.close();
    throw new Error(`whep ${res.status}`);
  }
  await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
  return pc;
}

export default function Player({ onMode }: { onMode?: (m: Mode) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [mode, setMode] = useState<Mode>('connecting');
  const [muted, setMuted] = useState(true);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const hlsRef = useRef<{ destroy(): void } | null>(null);

  const set = useCallback(
    (m: Mode) => {
      setMode(m);
      onMode?.(m);
    },
    [onMode],
  );

  const stop = useCallback(() => {
    pcRef.current?.close();
    pcRef.current = null;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    const v = ref.current;
    if (v) {
      v.srcObject = null;
      v.removeAttribute('src');
    }
  }, []);

  const connect = useCallback(async () => {
    const video = ref.current;
    if (!video || !BASE) return;
    stop();
    set('connecting');
    try {
      const pc = await whep(video);
      pcRef.current = pc;
      pc.onconnectionstatechange = () => {
        if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) set('offline');
      };
      await video.play().catch(() => undefined);
      set('webrtc');
      return;
    } catch {
      /* fall through to HLS */
    }
    try {
      const src = `${BASE}/hls/live/index.m3u8`;
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = src;
      } else {
        const { default: Hls } = await import('hls.js');
        if (!Hls.isSupported()) throw new Error('no hls');
        const hls = new Hls({ lowLatencyMode: true });
        hlsRef.current = hls;
        await new Promise<void>((resolve, reject) => {
          hls.on(Hls.Events.MANIFEST_PARSED, () => resolve());
          hls.on(Hls.Events.ERROR, (_e, d) => d.fatal && reject(new Error(d.details)));
          hls.loadSource(src);
          hls.attachMedia(video);
        });
      }
      await video.play().catch(() => undefined);
      set('hls');
    } catch {
      stop();
      set('offline');
    }
  }, [set, stop]);

  useEffect(() => {
    void connect();
    return stop;
  }, [connect, stop]);

  useEffect(() => {
    if (mode !== 'offline' || !BASE) return;
    const t = setTimeout(() => void connect(), 10_000);
    return () => clearTimeout(t);
  }, [mode, connect]);

  return (
    <div className={styles.player}>
      <video ref={ref} autoPlay playsInline muted={muted} />
      {mode !== 'webrtc' && mode !== 'hls' && (
        <div className={styles.offline}>
          <div>
            <strong>
              {BASE ? (mode === 'connecting' ? 'CONNECTING' : 'OFFLINE') : 'NO STREAM SERVER'}
            </strong>
            {BASE
              ? 'Waiting for the broadcast. This page retries by itself.'
              : 'Set NEXT_PUBLIC_STREAM_BASE_URL (see services/stream-server/README.md).'}
          </div>
        </div>
      )}
      <div className={styles.playerBar}>
        {(mode === 'webrtc' || mode === 'hls') && (
          <>
            <span className={`${styles.chip} ${styles.chipOn}`}>
              {mode === 'webrtc' ? 'webrtc · low latency' : 'hls'}
            </span>
            <button type="button" className={styles.btn} onClick={() => setMuted((m) => !m)}>
              {muted ? 'unmute' : 'mute'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
