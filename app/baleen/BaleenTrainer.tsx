'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CHORDS, HIGH, LOW, SECTIONS, chord, matches, nameOf, toMidiFile, type NoteEvent } from './chords';

type Mode = 'learn' | 'loop' | 'own';
type Voice = { stop: () => void };

const label = 'text-[11px] font-semibold uppercase tracking-[0.25em] text-vitae-green';
const box = 'rounded-2xl border border-[#00ff00]/30 p-5 sm:p-8';
const base = 'rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-[0.2em] transition disabled:opacity-30';
const btn = `${base} border-[#00ff00]/50 hover:border-[#00ff00] hover:text-vitae-green`;
const lit = `${base} border-[#00ff00] bg-[#00ff00] text-black`;

const NAMES = ['C', '', 'D', '', 'E', 'F', '', 'G', '', 'A', '', 'B'];
const isBlack = (n: number) => NAMES[n % 12] === '';
const WHITES = Array.from({ length: HIGH - LOW + 1 }, (_, i) => LOW + i).filter((n) => !isBlack(n));
const BLACKS = Array.from({ length: HIGH - LOW + 1 }, (_, i) => LOW + i).filter(isBlack);
const W = 24;
const H = 112;
const whiteX = (n: number) => WHITES.indexOf(n) * W;
const blackX = (n: number) => whiteX(n - 1) + W - 7;

const MODES: { id: Mode; name: string }[] = [
  { id: 'learn', name: '1 · Learn the chords' },
  { id: 'loop', name: '2 · Play the loops' },
  { id: 'own', name: '3 · Make your own' },
];

export default function BaleenTrainer() {
  const [mode, setMode] = useState<Mode>('learn');
  const [chordId, setChordId] = useState('Am');
  const [learned, setLearned] = useState<string[]>([]);
  const [sectionId, setSectionId] = useState('lead');
  const [step, setStep] = useState(0);
  const [held, setHeld] = useState<number[]>([]);
  const [devices, setDevices] = useState<string[]>([]);
  const [midi, setMidi] = useState<'idle' | 'on' | 'none' | 'denied'>('idle');
  const [sound, setSound] = useState(true);
  const [recording, setRecording] = useState(false);
  const [take, setTake] = useState<NoteEvent[]>([]);
  const [playing, setPlaying] = useState(false);

  const section = SECTIONS.find((s) => s.id === sectionId) ?? SECTIONS[0];
  const target = mode === 'learn' ? chord(chordId) : mode === 'loop' ? chord(section.loop[step % section.loop.length]) : null;

  const heldRef = useRef(new Set<number>());
  const live = useRef({ target, mode, sound, recording });
  const rec = useRef<{ start: number; events: NoteEvent[] }>({ start: 0, events: [] });
  const audio = useRef<{ ctx: AudioContext; out: AudioNode } | null>(null);
  const voices = useRef(new Map<number, Voice>());
  const timers = useRef<number[]>([]);
  const access = useRef<MIDIAccess | null>(null);

  useEffect(() => {
    live.current = { target, mode, sound, recording };
  });

  const wake = useCallback(() => {
    if (!audio.current) {
      const ctx = new AudioContext();
      const comp = ctx.createDynamicsCompressor();
      const master = ctx.createGain();
      master.gain.value = 0.6;
      master.connect(comp).connect(ctx.destination);
      audio.current = { ctx, out: master };
    }
    void audio.current.ctx.resume();
    return audio.current;
  }, []);

  const voiceOn = useCallback((note: number, vel: number) => {
    const a = audio.current;
    if (!a || a.ctx.state !== 'running') return;
    voices.current.get(note)?.stop();
    const now = a.ctx.currentTime;
    const freq = 440 * 2 ** ((note - 69) / 12);
    const amp = a.ctx.createGain();
    const filter = a.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1500;
    const oscs = (['sawtooth', 'triangle'] as const).map((type, i) => {
      const o = a.ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      o.detune.value = i * 7;
      o.connect(filter);
      o.start(now);
      return o;
    });
    filter.connect(amp).connect(a.out);
    amp.gain.setValueAtTime(0, now);
    amp.gain.linearRampToValueAtTime(0.06 + (vel / 127) * 0.14, now + 0.03);
    voices.current.set(note, {
      stop: () => {
        const t = a.ctx.currentTime;
        amp.gain.cancelScheduledValues(t);
        amp.gain.setTargetAtTime(0, t, 0.18);
        oscs.forEach((o) => o.stop(t + 1.2));
      },
    });
  }, []);

  const voiceOff = useCallback((note: number) => {
    voices.current.get(note)?.stop();
    voices.current.delete(note);
  }, []);

  const noteOn = useCallback(
    (note: number, vel = 96, replay = false) => {
      const now = live.current;
      heldRef.current.add(note);
      const all = [...heldRef.current];
      setHeld(all);
      if (now.sound) voiceOn(note, vel);
      if (now.recording && !replay) rec.current.events.push({ t: performance.now() - rec.current.start, on: true, note, vel });
      if (now.target && matches(now.target, all)) {
        const hit = now.target.id;
        if (now.mode === 'learn') setLearned((l) => (l.includes(hit) ? l : [...l, hit]));
        if (now.mode === 'loop') setStep((s) => s + 1);
      }
    },
    [voiceOn],
  );

  const noteOff = useCallback(
    (note: number, replay = false) => {
      heldRef.current.delete(note);
      setHeld([...heldRef.current]);
      voiceOff(note);
      if (live.current.recording && !replay) rec.current.events.push({ t: performance.now() - rec.current.start, on: false, note, vel: 0 });
    },
    [voiceOff],
  );

  const bind = useCallback(
    (m: MIDIAccess) => {
      const names: string[] = [];
      m.inputs.forEach((input) => {
        names.push(input.name ?? 'MIDI keyboard');
        input.onmidimessage = (e) => {
          const d = e.data;
          if (!d || d.length < 3) return;
          const kind = d[0] & 0xf0;
          if (kind === 0x90 && d[2] > 0) noteOn(d[1], d[2]);
          else if (kind === 0x80 || kind === 0x90) noteOff(d[1]);
        };
      });
      setDevices(names);
      setMidi(names.length ? 'on' : 'none');
    },
    [noteOn, noteOff],
  );

  const connect = async () => {
    wake();
    if (!('requestMIDIAccess' in navigator)) return setMidi('denied');
    try {
      const m = await navigator.requestMIDIAccess();
      access.current = m;
      m.onstatechange = () => bind(m);
      bind(m);
    } catch {
      setMidi('denied');
    }
  };

  const stopPlayback = useCallback(() => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    [...heldRef.current].forEach((n) => noteOff(n, true));
    setPlaying(false);
  }, [noteOff]);

  useEffect(() => {
    const t = timers;
    const v = voices;
    const a = access;
    return () => {
      t.current.forEach((id) => window.clearTimeout(id));
      v.current.forEach((voice) => voice.stop());
      a.current?.inputs.forEach((input) => {
        input.onmidimessage = null;
      });
    };
  }, []);

  const toggleRecord = () => {
    wake();
    if (recording) {
      setTake(rec.current.events.slice());
      setRecording(false);
    } else {
      stopPlayback();
      rec.current = { start: performance.now(), events: [] };
      setTake([]);
      setRecording(true);
    }
  };

  const play = () => {
    if (playing) return stopPlayback();
    wake();
    setPlaying(true);
    const first = take[0]?.t ?? 0;
    const end = take[take.length - 1]?.t ?? 0;
    timers.current = take.map((e) =>
      window.setTimeout(() => (e.on ? noteOn(e.note, e.vel, true) : noteOff(e.note, true)), e.t - first),
    );
    timers.current.push(window.setTimeout(stopPlayback, end - first + 400));
  };

  const download = () => {
    const first = take[0]?.t ?? 0;
    const url = URL.createObjectURL(
      new Blob([toMidiFile(take.map((e) => ({ ...e, t: e.t - first })))], { type: 'audio/midi' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vitaegis-sketch.mid';
    a.click();
    URL.revokeObjectURL(url);
  };

  const hear = () => {
    if (!target) return;
    wake();
    const notes = [target.left, ...target.right];
    notes.forEach((n) => voiceOn(n, 90));
    window.setTimeout(() => notes.forEach((n) => voices.current.get(n)?.stop()), 1400);
  };

  const press = (n: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    wake();
    noteOn(n);
  };
  const release = (n: number) => () => heldRef.current.has(n) && noteOff(n);

  const want = new Set(target ? target.right : []);
  const wantPc = new Set(target ? target.right.map((n) => n % 12) : []);
  const fill = (n: number) => {
    const down = held.includes(n);
    if (down) return !target || wantPc.has(n % 12) ? '#00ff00' : '#8a8a8a';
    if (want.has(n)) return '#7dff7d';
    if (target && n === target.left) return '#d2ffd2';
    return isBlack(n) ? '#0a0a0a' : '#ffffff';
  };
  const keyProps = (n: number) => ({
    fill: fill(n),
    onPointerDown: press(n),
    onPointerUp: release(n),
    onPointerLeave: release(n),
    onPointerCancel: release(n),
    style: { cursor: 'pointer', touchAction: 'none' as const },
  });

  const loopCount = Math.floor(step / section.loop.length);
  const playingName = nameOf(held);
  const status =
    midi === 'on'
      ? `Connected: ${devices.join(', ')}`
      : midi === 'none'
        ? 'No keyboard found. Plug the Arturia in by USB; it shows up here on its own.'
        : midi === 'denied'
          ? 'This browser blocked MIDI. Use Chrome or Edge on the PC and allow MIDI when asked.'
          : 'Plug the Arturia in by USB, then connect. You can also click the keys below.';

  return (
    <section id="trainer" className={box}>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={connect} className={midi === 'on' ? lit : btn}>
          {midi === 'on' ? 'Keyboard connected' : 'Connect keyboard'}
        </button>
        <button type="button" onClick={() => setSound((s) => !s)} className={btn} aria-pressed={sound}>
          Page sound {sound ? 'on' : 'off'}
        </button>
        <p className="basis-full text-sm font-light text-white/60" role="status">
          {status}
        </p>
      </div>

      <div className="mt-6 flex flex-wrap gap-2">
        {MODES.map((m) => (
          <button key={m.id} type="button" onClick={() => setMode(m.id)} className={mode === m.id ? lit : btn}>
            {m.name}
          </button>
        ))}
      </div>

      <div className="mt-6 min-h-[11rem]">
        {mode === 'learn' && (
          <>
            <div className="flex flex-wrap gap-2">
              {CHORDS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setChordId(c.id)}
                  className={chordId === c.id ? lit : btn}
                >
                  {c.id}
                  {learned.includes(c.id) ? ' ✓' : ''}
                </button>
              ))}
            </div>
            <h3 className="mt-6 text-4xl font-bold tracking-[0.08em]">{chordId}</h3>
            <p className="mt-1 font-mono text-lg tracking-[0.3em] text-vitae-green">{chord(chordId).letters}</p>
            <p className="mt-2 font-light text-white/70">{chord(chordId).use}</p>
            <p className="mt-3 font-light text-white/90" role="status">
              {learned.includes(chordId)
                ? 'Got it. Pick the next chord.'
                : 'Right hand holds the green keys together. Left hand adds the pale green key.'}
            </p>
            <p className={`${label} mt-3`}>
              {learned.length} of {CHORDS.length} learned
            </p>
          </>
        )}

        {mode === 'loop' && (
          <>
            <div className="flex flex-wrap gap-2">
              {SECTIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setSectionId(s.id);
                    setStep(0);
                  }}
                  className={sectionId === s.id ? lit : btn}
                >
                  {s.title}
                </button>
              ))}
            </div>
            <p className={`${label} mt-6`}>{section.bars}</p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {section.loop.map((id, i) => (
                <span
                  key={id}
                  className={`rounded-xl border px-4 py-2 text-2xl font-bold tracking-[0.08em] ${
                    i === step % section.loop.length
                      ? 'border-[#00ff00] text-vitae-green'
                      : 'border-white/15 text-white/40'
                  }`}
                >
                  {id}
                </span>
              ))}
            </div>
            <p className="mt-3 font-light text-white/70">{section.feel}</p>
            <p className="mt-3 font-light text-white/90" role="status">
              Play the lit chord and the next one lights up. Loops played: {loopCount}
            </p>
          </>
        )}

        {mode === 'own' && (
          <>
            <p className="font-light text-white/90">
              Stay on the white keys and everything fits: that is A minor, the key of the piece. Hold A, F, E or D low
              in the left hand and move chords or single notes on top.
            </p>
            <p className="mt-4 text-4xl font-bold tracking-[0.08em]" role="status">
              {playingName ?? <span className="text-white/25">Play a chord</span>}
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" onClick={toggleRecord} className={recording ? lit : btn}>
                {recording ? 'Stop recording' : 'Record'}
              </button>
              <button type="button" onClick={play} disabled={!take.length || recording} className={btn}>
                {playing ? 'Stop' : 'Play back'}
              </button>
              <button type="button" onClick={download} disabled={!take.length || recording} className={btn}>
                Download MIDI
              </button>
            </div>
            <p className="mt-3 text-sm font-light text-white/60">
              {take.length
                ? `${take.filter((e) => e.on).length} notes recorded. Drag the downloaded file onto a MIDI track in Ableton.`
                : 'Record an idea here, then download it as a MIDI file for Ableton.'}
            </p>
          </>
        )}
      </div>

      {target && (
        <button type="button" onClick={hear} className={`${btn} mt-2`}>
          Hear {target.id}
        </button>
      )}

      <div className="mt-6 overflow-x-auto pb-2">
        <svg
          viewBox={`0 0 ${WHITES.length * W} ${H}`}
          className="block h-auto w-full min-w-[640px] select-none"
          role="img"
          aria-label={`49-key keyboard${target ? ` showing ${target.id}: ${target.letters}` : ''}`}
        >
          {WHITES.map((n) => (
            <g key={n}>
              <rect x={whiteX(n) + 0.5} y={0.5} width={W - 1} height={H - 1} rx={3} stroke="#000" {...keyProps(n)} />
              {(want.has(n) || n === target?.left || n % 12 === 0) && (
                <text
                  x={whiteX(n) + W / 2}
                  y={H - 9}
                  textAnchor="middle"
                  fontSize={n % 12 === 0 && !want.has(n) && n !== target?.left ? 7 : 10}
                  fontWeight={700}
                  fill="#000"
                  opacity={want.has(n) || n === target?.left ? 1 : 0.45}
                  pointerEvents="none"
                >
                  {n % 12 === 0 && !want.has(n) && n !== target?.left ? `C${Math.floor(n / 12) - 1}` : NAMES[n % 12]}
                </text>
              )}
            </g>
          ))}
          {BLACKS.map((n) => (
            <rect key={n} x={blackX(n)} y={0} width={14} height={68} rx={2} stroke="#000" {...keyProps(n)} />
          ))}
        </svg>
      </div>
      <p className="mt-2 text-xs font-light text-white/45">
        Green: right hand. Pale green: left hand. Grey: a key that is not in the chord. C4 is middle C.
      </p>
    </section>
  );
}
