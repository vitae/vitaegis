'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  DEFAULTS,
  GRID,
  buildTooth,
  cleanParams,
  measurePrep,
  scoreRestoration,
  smooth,
  type Params,
} from './engine';

const STEPS: [string, string, string][] = [
  [
    'Scan the prepared cavity',
    'SCAN 01',
    'The student cuts the cavity on the mannequin. The jaw is scanned and saved as before.stl. Depth and width are measured straight from this scan, so the preparation gets its own grade.',
  ],
  [
    'Place the filling, scan again',
    'SCAN 02',
    'The student restores the tooth with composite, shapes it and polishes it. A second scan is saved as after.stl.',
  ],
  [
    'Align the two scans',
    'REGISTER',
    'The software locks after.stl onto before.stl using surfaces that did not change: the neighboring teeth and the untouched enamel. Nobody positions anything by hand.',
  ],
  [
    'Measure against the ideal',
    'DEVIATION',
    'Every point on the filling is compared with reference.stl, the intact typodont tooth scanned once by faculty. Green is inside tolerance, red is overfilled, blue is underfilled. Hover the tooth to read a point.',
  ],
  [
    'Grade',
    'RESULT',
    'The deviations feed the rubric. Change any exam parameter below and the same filling is re-graded instantly.',
  ],
];

const CAM: [number, number, number][] = [
  [3, 24, 15],
  [4, 22, 14],
  [0, 20, 29],
  [2, 23, 12],
  [2, 23, 12],
];

const FIELDS: [keyof Params, string, string, number][] = [
  ['tol', 'Tolerance', '± mm', 0.05],
  ['pass', 'Pass mark', 'points', 1],
  ['wSurface', 'Weight: surface accuracy', '%', 5],
  ['wMargin', 'Weight: margin', '%', 5],
  ['wOver', 'Weight: overfill', '%', 5],
  ['wUnder', 'Weight: underfill', '%', 5],
  ['failOver', 'Auto-fail overfill above', 'mm', 0.05],
  ['failUnder', 'Auto-fail underfill below', 'mm', 0.05],
];

type Scan = 'before' | 'after' | 'reference';

const SCANS: [Scan, string, string][] = [
  ['before', 'before.stl', 'PREPARED CAVITY'],
  ['after', 'after.stl', 'FINISHED FILLING'],
  ['reference', 'reference.stl', 'IDEAL TOOTH'],
];

type Api = { setStep: (n: number, instant?: boolean) => void; showScan: (s: Scan) => void; setTol: (t: number) => void; setMesh: (on: boolean) => void };

export default function ScanGrader() {
  const tooth = useMemo(() => buildTooth(), []);
  const prep = useMemo(() => measurePrep(tooth), [tooth]);
  const [step, setStep] = useState(1);
  const [params, setParams] = useState<Params>(DEFAULTS);
  const [mesh, setMesh] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [view, setView] = useState<Scan | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const alignRef = useRef<HTMLSpanElement>(null);
  const api = useRef<Api | null>(null);
  const live = useRef({ step: 1, tol: DEFAULTS.tol });

  const score = useMemo(() => scoreRestoration(tooth, params), [tooth, params]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('dentalexam.params');
      if (saved) setParams(cleanParams(JSON.parse(saved)));
    } catch {}
  }, []);

  useEffect(() => {
    live.current.tol = params.tol;
    api.current?.setTol(params.tol);
    try {
      localStorage.setItem('dentalexam.params', JSON.stringify(params));
    } catch {}
  }, [params]);

  useEffect(() => {
    live.current.step = step;
    if (view) api.current?.showScan(view);
    else api.current?.setStep(step);
  }, [step, view]);

  useEffect(() => {
    api.current?.setMesh(mesh);
  }, [mesh]);

  useEffect(() => {
    if (!playing) return;
    if (step >= 5) {
      setPlaying(false);
      return;
    }
    const id = setTimeout(() => setStep((s) => Math.min(5, s + 1)), 4200);
    return () => clearTimeout(id);
  }, [playing, step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input')) return;
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      setPlaying(false);
      setView(null);
      setStep((s) => Math.min(5, Math.max(1, s + (e.key === 'ArrowRight' ? 1 : -1))));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const wrap = wrapRef.current!;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const T = tooth;
    const V = T.count;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.localClippingEnabled = true;
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x000000, 45, 120);
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 400);
    camera.position.set(...CAM[0]);
    const controls = new OrbitControls(camera, canvas);
    controls.target.set(0, 3, 0);
    controls.enableDamping = true;
    controls.enablePan = false;
    controls.minDistance = 10;
    controls.maxDistance = 60;
    controls.maxPolarAngle = Math.PI * 0.52;

    scene.add(new THREE.HemisphereLight(0xffffff, 0x003b12, 1.7));
    const key = new THREE.DirectionalLight(0xffffff, 2.3);
    key.position.set(8, 20, 12);
    scene.add(key);
    const glow = new THREE.PointLight(0x00ff00, 60, 60);
    glow.position.set(-10, 9, -10);
    scene.add(glow);

    const floor = new THREE.GridHelper(240, 120, 0x00ff00, 0x0b4a1a);
    floor.position.y = -3.5;
    const floorMat = floor.material as THREE.Material;
    floorMat.transparent = true;
    floorMat.opacity = 0.4;
    scene.add(floor);

    const clip = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1e4);
    const planes = [clip];

    const makeGeo = (y: Float32Array) => {
      const p = new Float32Array(V * 3);
      for (let k = 0; k < V; k++) {
        p[k * 3] = T.x[k];
        p[k * 3 + 1] = y[k];
        p[k * 3 + 2] = T.z[k];
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      g.setIndex(T.index);
      g.computeVertexNormals();
      return g;
    };
    const lineIndex: number[] = [];
    const W = GRID + 1;
    for (let j = 0; j <= GRID; j += 5)
      for (let i = 0; i < GRID; i++) lineIndex.push(j * W + i, j * W + i + 1);
    for (let i = 0; i <= GRID; i += 5)
      for (let j = 0; j < GRID; j++) lineIndex.push(j * W + i, (j + 1) * W + i);
    const linesOf = (g: THREE.BufferGeometry) => {
      const l = new THREE.BufferGeometry();
      l.setAttribute('position', g.attributes.position);
      l.setIndex(lineIndex);
      return l;
    };

    const C = (hex: string) => new THREE.Color(hex);
    const ENAMEL = C('#05240f');
    const DENTIN = C('#0f7a30');
    const FILL = C('#dcffe6');
    const DIM = C('#0a0f0c');
    const HG = C('#00ff00');
    const HY = C('#ffd000');
    const HR = C('#ff2a2a');
    const HC = C('#00d5ff');
    const HB = C('#2a55ff');

    const arch = new THREE.Group();
    scene.add(arch);
    const toothGeo = makeGeo(T.prep);
    const colors = new Float32Array(V * 3);
    toothGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const skin = { roughness: 0.42, metalness: 0.15, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, clippingPlanes: planes };
    const toothMat = new THREE.MeshStandardMaterial({ vertexColors: true, ...skin });
    const toothMesh = new THREE.Mesh(toothGeo, toothMat);
    arch.add(toothMesh);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x00ff00, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, clippingPlanes: planes });
    const toothLines = new THREE.LineSegments(linesOf(toothGeo), lineMat);
    arch.add(toothLines);

    const idealGeo = makeGeo(T.ideal);
    const idealLines = linesOf(idealGeo);
    const nbMat = new THREE.MeshStandardMaterial({ color: ENAMEL, ...skin });
    const NB: [number, number, number, number][] = [
      [10.6, 1.08, 1, 1.05],
      [-8.8, 0.72, 1.04, 0.8],
    ];
    const place = (o: THREE.Object3D, [x, sx, sy, sz]: [number, number, number, number]) => {
      o.position.x = x;
      o.scale.set(sx, sy, sz);
      return o;
    };
    const nbLines: THREE.LineSegments[] = [];
    NB.forEach((n) => {
      arch.add(place(new THREE.Mesh(idealGeo, nbMat), n));
      const l = new THREE.LineSegments(idealLines, lineMat);
      nbLines.push(l);
      arch.add(place(l, n));
    });

    const gs = new THREE.Shape();
    const gw = 17;
    const gd = 7.2;
    const gr = 5;
    gs.moveTo(-gw + gr, -gd);
    gs.lineTo(gw - gr, -gd);
    gs.quadraticCurveTo(gw, -gd, gw, -gd + gr);
    gs.lineTo(gw, gd - gr);
    gs.quadraticCurveTo(gw, gd, gw - gr, gd);
    gs.lineTo(-gw + gr, gd);
    gs.quadraticCurveTo(-gw, gd, -gw, gd - gr);
    gs.lineTo(-gw, -gd + gr);
    gs.quadraticCurveTo(-gw, -gd, -gw + gr, -gd);
    const gumGeo = new THREE.ExtrudeGeometry(gs, { depth: 3.4, bevelEnabled: true, bevelSize: 0.8, bevelThickness: 0.8, bevelSegments: 3, curveSegments: 10 });
    const gum = new THREE.Mesh(gumGeo, new THREE.MeshStandardMaterial({ color: 0x020a05, roughness: 0.5, metalness: 0.3, transparent: true, opacity: 0.9, clippingPlanes: planes }));
    gum.rotation.x = Math.PI / 2;
    gum.position.set(0.9, 0.6, 0);
    arch.add(gum);
    const gumEdges = new THREE.LineSegments(new THREE.EdgesGeometry(gumGeo, 20), new THREE.LineBasicMaterial({ color: 0x00ff00, transparent: true, opacity: 0.28, clippingPlanes: planes }));
    gumEdges.rotation.copy(gum.rotation);
    gumEdges.position.copy(gum.position);
    arch.add(gumEdges);

    const ghost = new THREE.Group();
    ghost.visible = false;
    scene.add(ghost);
    const ghostMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false });
    const afterGeo = makeGeo(T.after);
    ghost.add(new THREE.LineSegments(linesOf(afterGeo), ghostMat));
    NB.forEach((n) => ghost.add(place(new THREE.LineSegments(idealLines, ghostMat), n)));

    const sheet = new THREE.Mesh(
      new THREE.PlaneGeometry(15, 13),
      new THREE.MeshBasicMaterial({ color: 0x00ff00, transparent: true, opacity: 0.16, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    sheet.rotation.y = Math.PI / 2;
    sheet.position.y = 3;
    sheet.visible = false;
    scene.add(sheet);
    const beam = new THREE.LineSegments(new THREE.EdgesGeometry(sheet.geometry), new THREE.LineBasicMaterial({ color: 0xb6ffb6 }));
    sheet.add(beam);

    const tmp = new THREE.Color();
    const heat = (d: number, tol: number) => {
      const a = Math.abs(d) / tol;
      if (a <= 1) return tmp.copy(HG);
      const k = Math.min(1, (a - 1) / 2);
      const mid = d > 0 ? HY : HC;
      const end = d > 0 ? HR : HB;
      return k < 0.5 ? tmp.copy(HG).lerp(mid, k * 2) : tmp.copy(mid).lerp(end, (k - 0.5) * 2);
    };
    const paint = (mode: 'prep' | 'fill' | 'dim' | 'heat' | 'plain') => {
      for (let k = 0; k < V; k++) {
        if (mode === 'plain') tmp.copy(ENAMEL);
        else if (mode === 'prep') tmp.copy(ENAMEL).lerp(DENTIN, 1 - smooth(0.82, 1.0, T.edge[k]));
        else if (mode === 'fill') tmp.copy(ENAMEL).lerp(FILL, T.inside[k]);
        else if (mode === 'dim') tmp.copy(DIM);
        else {
          heat(T.dev[k], live.current.tol);
          if (T.inside[k] < 0.5) tmp.lerp(ENAMEL, 0.78);
        }
        colors[k * 3] = tmp.r;
        colors[k * 3 + 1] = tmp.g;
        colors[k * 3 + 2] = tmp.b;
      }
      toothGeo.attributes.color.needsUpdate = true;
    };
    const shape = (t: number, from = T.prep, to = T.after) => {
      const p = toothGeo.attributes.position.array as Float32Array;
      for (let k = 0; k < V; k++) p[k * 3 + 1] = from[k] + (to[k] - from[k]) * t;
      toothGeo.attributes.position.needsUpdate = true;
      toothGeo.computeVertexNormals();
    };

    const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
    const camFrom = new THREE.Vector3();
    const camGoal = new THREE.Vector3();
    let current = 0;
    let anim = 1;
    let animStart = 0;
    let showMesh = true;

    const frame = (p: number) => {
      const e = ease(p);
      if (current === 1) {
        const x = -19 + 38 * p;
        clip.constant = p >= 1 ? 1e4 : x;
        sheet.visible = p < 1;
        sheet.position.x = x;
      }
      if (current === 2) shape(e);
      if (current === 3) {
        const q = 1 - e;
        ghost.position.set(2.4 * q, 1.6 * q, -1.8 * q);
        ghost.rotation.set(0.14 * q, 0.28 * q, -0.09 * q);
        if (alignRef.current)
          alignRef.current.textContent = `${(0.02 + 1.86 * q).toFixed(2)} mm${p >= 1 ? '  ✓ locked' : ''}`;
      }
    };
    const applyStep = (n: number, instant?: boolean) => {
      current = n;
      ghost.visible = n === 3;
      sheet.visible = false;
      clip.constant = 1e4;
      const heatOn = n >= 4;
      lineMat.color.set(heatOn ? 0xffffff : 0x00ff00);
      lineMat.opacity = n === 3 ? 0.3 : heatOn ? 0.16 : 0.6;
      toothLines.visible = showMesh;
      nbLines.forEach((l) => (l.visible = showMesh));
      if (n === 1) {
        shape(0);
        paint('prep');
      } else if (n === 2) paint('fill');
      else if (n === 3) {
        shape(0);
        paint('dim');
      } else {
        shape(1);
        paint('heat');
      }
      nbMat.color.copy(n === 3 ? DIM : ENAMEL);
      camFrom.copy(camera.position);
      camGoal.set(...CAM[n - 1]);
      animStart = performance.now();
      anim = instant || reduce ? 1 : 0;
      if (anim === 1) {
        camera.position.copy(camGoal);
        frame(1);
      }
    };

    const showScan = (s: Scan) => {
      current = 0;
      ghost.visible = false;
      sheet.visible = false;
      clip.constant = 1e4;
      lineMat.color.set(0x00ff00);
      lineMat.opacity = 0.6;
      nbMat.color.copy(ENAMEL);
      if (s === 'before') shape(0);
      else if (s === 'after') shape(1);
      else shape(1, T.prep, T.ideal);
      paint(s === 'before' ? 'prep' : s === 'after' ? 'fill' : 'plain');
      camFrom.copy(camera.position);
      camGoal.set(3, 24, 15);
      animStart = performance.now();
      anim = reduce ? 1 : 0;
      if (anim === 1) camera.position.copy(camGoal);
    };

    api.current = {
      setStep: applyStep,
      showScan,
      setTol: () => {
        if (current >= 4) paint('heat');
      },
      setMesh: (on) => {
        showMesh = on;
        toothLines.visible = on;
        nbLines.forEach((l) => (l.visible = on));
      },
    };

    const resize = () => {
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();
    applyStep(live.current.step, live.current.step !== 1);

    let raf = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (anim < 1) {
        const span = current === 3 ? 2600 : current === 1 ? 2800 : 1700;
        anim = Math.min(1, (now - animStart) / span);
        camera.position.lerpVectors(camFrom, camGoal, ease(Math.min(1, anim * 1.6)));
        frame(anim);
      }
      controls.update();
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(tick);

    const ray = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    const tip = tipRef.current!;
    const onMove = (e: PointerEvent) => {
      if (current < 4) {
        tip.style.display = 'none';
        return;
      }
      const r = canvas.getBoundingClientRect();
      mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(mouse, camera);
      const hit = ray.intersectObject(toothMesh)[0];
      if (!hit?.face) {
        tip.style.display = 'none';
        return;
      }
      const d = T.dev[hit.face.a];
      const word = Math.abs(d) <= live.current.tol ? 'within tolerance' : d > 0 ? 'overfilled' : 'underfilled';
      tip.textContent = `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(2)} mm · ${word}`;
      tip.style.left = `${e.clientX - r.left}px`;
      tip.style.top = `${e.clientY - r.top}px`;
      tip.style.display = 'block';
    };
    const onLeave = () => (tip.style.display = 'none');
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      controls.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose());
      });
      renderer.dispose();
      api.current = null;
    };
  }, [tooth]);

  const go = (n: number) => {
    setPlaying(false);
    setView(null);
    setStep(Math.min(5, Math.max(1, n)));
  };
  const setField = (key: keyof Params, value: string) => {
    const v = Number(value);
    if (Number.isFinite(v)) setParams((p) => ({ ...p, [key]: v }));
  };
  const inRange = (v: number, lo: number, hi: number) => v >= lo && v <= hi;
  const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`;

  return (
    <section className="dx-bench" aria-label="Scan grading prototype">
      <div className="dx-glass dx-view" ref={wrapRef}>
        <canvas ref={canvasRef} aria-label="3D view of the scanned tooth" />
        <svg className="dx-reticle" viewBox="0 0 200 200" aria-hidden>
          <circle cx="100" cy="100" r="96" />
          <circle cx="100" cy="100" r="88" strokeDasharray="1 5" />
          <path d="M100 0v14M100 186v14M0 100h14M186 100h14" />
        </svg>
        <span className="dx-rule dx-rule-x" aria-hidden />
        <span className="dx-rule dx-rule-y" aria-hidden />
        <div className="dx-files" role="group" aria-label="View a single scan">
          {SCANS.map(([id, file]) => {
            const used = id === 'before' ? step === 1 || step >= 3 : id === 'after' ? step >= 2 : step >= 4;
            return (
              <button
                key={id}
                type="button"
                className={view === id ? 'on viewing' : !view && used ? 'on' : ''}
                aria-pressed={view === id}
                title={view === id ? 'Back to the walkthrough' : `View ${file} on its own`}
                onClick={() => {
                  setPlaying(false);
                  setView(view === id ? null : id);
                }}
              >
                {file}
              </button>
            );
          })}
        </div>
        <div className="dx-mode" aria-hidden>
          {view ? `VIEWING ${view.toUpperCase()}.STL · ${SCANS.find((s) => s[0] === view)![2]}` : STEPS[step - 1][1]} ·
          TOOTH #31 · SIMULATED DATA
        </div>
        {step >= 4 && !view && (
          <div className="dx-legend">
            <strong>Deviation from ideal</strong>
            <i />
            <div>
              <span>−{(params.tol * 3).toFixed(2)}</span>
              <span>0</span>
              <span>+{(params.tol * 3).toFixed(2)} mm</span>
            </div>
            <div>
              <span>Underfilled</span>
              <span>Overfilled</span>
            </div>
          </div>
        )}
        <div className="dx-tip" ref={tipRef} />
        <p className="dx-hint">Drag to rotate · scroll to zoom</p>
      </div>

      <aside className="dx-glass dx-side">
        <ol className="dx-steps">
          {STEPS.map(([title], i) => (
            <li key={title}>
              <button onClick={() => go(i + 1)} aria-current={!view && step === i + 1 ? 'step' : undefined}>
                <span>{String(i + 1).padStart(2, '0')}</span>
                {title}
              </button>
            </li>
          ))}
        </ol>
        <div aria-live="polite">
          <h2>{STEPS[step - 1][0]}</h2>
          <p>{STEPS[step - 1][2]}</p>
        </div>
        <div className="dx-nav">
          <button onClick={() => go(step - 1)} disabled={step === 1}>
            Back
          </button>
          <button className="primary" onClick={() => go(step + 1)} disabled={step === 5}>
            Next step
          </button>
          <button
            onClick={() => {
              if (playing) return setPlaying(false);
              setView(null);
              setStep(1);
              setPlaying(true);
            }}
          >
            {playing ? 'Stop' : 'Play all'}
          </button>
        </div>

        {step === 1 && (
          <table className="dx-read">
            <caption>Measured from before.stl</caption>
            <tbody>
              <tr>
                <th>Pulpal floor depth</th>
                <td>{prep.depth.toFixed(2)} mm</td>
                <td>{inRange(prep.depth, 1, 3) ? '✓ 1.0–3.0' : '✗ 1.0–3.0'}</td>
              </tr>
              <tr>
                <th>Isthmus width</th>
                <td>{prep.width.toFixed(2)} mm</td>
                <td>{inRange(prep.width, 1, 2) ? '✓ 1.0–2.0' : '✗ 1.0–2.0'}</td>
              </tr>
              <tr>
                <th>Outline length</th>
                <td>{prep.length.toFixed(2)} mm</td>
                <td>info</td>
              </tr>
            </tbody>
          </table>
        )}
        {step === 3 && (
          <p className="dx-align">
            Fit error on untouched surfaces <span ref={alignRef} />
          </p>
        )}
        {step >= 4 && (
          <div className="dx-result">
            <div className="dx-total">
              <b>{Math.round(score.total)}</b>
              <span className={score.pass ? 'pass' : 'fail'}>{score.pass ? '✓ PASS' : '✗ NOT PASSING'}</span>
            </div>
            <table className="dx-read">
              <tbody>
                <tr>
                  <th>Surface within tolerance</th>
                  <td>{score.surface.toFixed(0)}%</td>
                </tr>
                <tr>
                  <th>Margin within tolerance</th>
                  <td>{score.margin.toFixed(0)}%</td>
                </tr>
                <tr>
                  <th>Highest overfill</th>
                  <td>+{score.maxOver.toFixed(2)} mm</td>
                </tr>
                <tr>
                  <th>Deepest underfill</th>
                  <td>−{score.maxUnder.toFixed(2)} mm</td>
                </tr>
                <tr>
                  <th>Net volume vs ideal</th>
                  <td>{signed(score.volume)} mm³</td>
                </tr>
              </tbody>
            </table>
            {score.autoFail.map((f) => (
              <p key={f} className="dx-flag">
                Auto-fail: {f}
              </p>
            ))}
          </div>
        )}
        <label className="dx-check">
          <input id="dx-mesh" type="checkbox" checked={mesh} onChange={(e) => setMesh(e.target.checked)} />
          Show surface grid
        </label>
      </aside>

      <div className="dx-glass dx-params">
        <div className="dx-params-head">
          <div>
            <p className="dx-label">Exam parameters</p>
            <h2>Set the passing standard</h2>
            <p>
              These are starting values. Replace them with the school&rsquo;s own numbers and the grade above
              updates. Your browser remembers them.
            </p>
          </div>
          <button onClick={() => setParams(DEFAULTS)}>Reset to defaults</button>
        </div>
        <div className="dx-fields">
          {FIELDS.map(([key, label, unit, stepSize]) => (
            <label key={key} htmlFor={`dx-${key}`}>
              <span>{label}</span>
              <span className="dx-input">
                <input
                  id={`dx-${key}`}
                  type="number"
                  inputMode="decimal"
                  step={stepSize}
                  min={0}
                  value={params[key]}
                  onChange={(e) => setField(key, e.target.value)}
                />
                <em>{unit}</em>
              </span>
            </label>
          ))}
        </div>
      </div>
    </section>
  );
}
