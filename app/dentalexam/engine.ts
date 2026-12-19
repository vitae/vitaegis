export const GRID = 120;
const H = 7;
const A = 5;
const B = 5.2;
const K = 0.7;

export type Tooth = {
  count: number;
  x: Float32Array;
  z: Float32Array;
  ideal: Float32Array;
  prep: Float32Array;
  after: Float32Array;
  inside: Float32Array;
  edge: Float32Array;
  dev: Float32Array;
  index: number[];
};

export type Params = {
  tol: number;
  pass: number;
  wSurface: number;
  wMargin: number;
  wOver: number;
  wUnder: number;
  failOver: number;
  failUnder: number;
};

export const DEFAULTS: Params = {
  tol: 0.3,
  pass: 75,
  wSurface: 40,
  wMargin: 30,
  wOver: 15,
  wUnder: 15,
  failOver: 1.0,
  failUnder: 0.5,
};

export type Score = {
  surface: number;
  margin: number;
  maxOver: number;
  maxUnder: number;
  volume: number;
  total: number;
  autoFail: string[];
  pass: boolean;
};

export type PrepMeasure = { depth: number; width: number; length: number };

export const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const bump = (x: number, y: number, cx: number, cy: number, s: number) =>
  Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / s);

export function buildTooth(n = GRID): Tooth {
  const count = (n + 1) * (n + 1);
  const t: Tooth = {
    count,
    x: new Float32Array(count),
    z: new Float32Array(count),
    ideal: new Float32Array(count),
    prep: new Float32Array(count),
    after: new Float32Array(count),
    inside: new Float32Array(count),
    edge: new Float32Array(count),
    dev: new Float32Array(count),
    index: [],
  };
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const k = j * (n + 1) + i;
      let u = (i / n) * 2 - 1;
      let v = (j / n) * 2 - 1;
      u = Math.sign(u) * (1 - (1 - Math.abs(u)) ** 1.5);
      v = Math.sign(v) * (1 - (1 - Math.abs(v)) ** 1.5);
      const r = Math.min(1, (Math.abs(u) ** 6 + Math.abs(v) ** 6) ** (1 / 6));
      const dome = H * (1 - r ** 5) ** 0.4;
      const f = 0.86 + 0.14 * Math.sin(Math.PI * (dome / H) ** 0.7);
      t.x[k] = A * u * Math.sqrt(1 - (K * v * v) / 2) * f;
      t.z[k] = B * v * Math.sqrt(1 - (K * u * u) / 2) * f;
      const groove =
        -0.55 * Math.exp(-((v / 0.09) ** 2)) * (1 - smooth(0.6, 0.85, Math.abs(u))) -
        0.5 * Math.exp(-((u / 0.09) ** 2)) * (1 - smooth(0.55, 0.8, Math.abs(v)));
      const anatomy =
        1.25 *
          (bump(u, v, 0.5, 0.5, 0.09) +
            bump(u, v, -0.5, 0.5, 0.09) +
            bump(u, v, 0.5, -0.5, 0.09) +
            bump(u, v, -0.5, -0.5, 0.09)) -
        1.0 * bump(u, v, 0, 0, 0.18) +
        groove;
      const ideal = dome + (1 - r ** 4) * anatomy;
      t.ideal[k] = ideal;
      const d = ((Math.abs(u) / 0.52) ** 4 + (Math.abs(v) / 0.2) ** 4) ** 0.25;
      t.edge[k] = d;
      t.prep[k] = ideal + (H - 2.9 - ideal) * (1 - smooth(0.9, 1.0, d));
      const soft = 1 - smooth(0.95, 1.08, d);
      t.inside[k] = soft;
      const err =
        0.45 * bump(u, v, 0.22, -0.04, 0.02) -
        0.5 * bump(u, v, -0.42, 0.08, 0.012) -
        0.45 * groove +
        0.03 * Math.sin(u * 31) * Math.cos(v * 27);
      t.after[k] = ideal + soft * err + 0.006 * Math.sin(u * 90 + v * 70);
      t.dev[k] = t.after[k] - ideal;
    }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      const b = a + 1;
      const c = a + n + 1;
      t.index.push(a, c, b, b, c, c + 1);
    }
  return t;
}

export function measurePrep(t: Tooth): PrepMeasure {
  let rim = 0;
  let rimN = 0;
  let floor = 0;
  let floorN = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let k = 0; k < t.count; k++) {
    const d = t.edge[k];
    if (d > 1.0 && d < 1.08) {
      rim += t.prep[k];
      rimN++;
    }
    if (d < 0.6) {
      floor += t.prep[k];
      floorN++;
    }
    if (d < 0.95) {
      minX = Math.min(minX, t.x[k]);
      maxX = Math.max(maxX, t.x[k]);
      minZ = Math.min(minZ, t.z[k]);
      maxZ = Math.max(maxZ, t.z[k]);
    }
  }
  return { depth: rim / rimN - floor / floorN, width: maxZ - minZ, length: maxX - minX };
}

export function scoreRestoration(t: Tooth, p: Params): Score {
  let n = 0;
  let within = 0;
  let mN = 0;
  let mIn = 0;
  let maxOver = 0;
  let maxUnder = 0;
  for (let k = 0; k < t.count; k++) {
    if (t.inside[k] < 0.5) continue;
    const d = t.dev[k];
    const ok = Math.abs(d) <= p.tol;
    n++;
    if (ok) within++;
    if (t.edge[k] > 0.86) {
      mN++;
      if (ok) mIn++;
    }
    if (d > maxOver) maxOver = d;
    if (-d > maxUnder) maxUnder = -d;
  }
  let volume = 0;
  for (let q = 0; q < t.index.length; q += 3) {
    const a = t.index[q];
    const b = t.index[q + 1];
    const c = t.index[q + 2];
    if (t.inside[a] < 0.5 && t.inside[b] < 0.5 && t.inside[c] < 0.5) continue;
    const area =
      Math.abs((t.x[b] - t.x[a]) * (t.z[c] - t.z[a]) - (t.x[c] - t.x[a]) * (t.z[b] - t.z[a])) / 2;
    volume += (area * (t.dev[a] * t.inside[a] + t.dev[b] * t.inside[b] + t.dev[c] * t.inside[c])) / 3;
  }
  const surface = (within / n) * 100;
  const margin = (mIn / mN) * 100;
  const peak = (x: number) => 100 * Math.min(1, Math.max(0, 1 - (x - p.tol) / (3 * p.tol)));
  const wSum = p.wSurface + p.wMargin + p.wOver + p.wUnder || 1;
  const total =
    (p.wSurface * surface + p.wMargin * margin + p.wOver * peak(maxOver) + p.wUnder * peak(maxUnder)) /
    wSum;
  const autoFail: string[] = [];
  if (maxOver > p.failOver) autoFail.push(`Overfill above ${p.failOver.toFixed(2)} mm`);
  if (maxUnder > p.failUnder) autoFail.push(`Underfill deeper than ${p.failUnder.toFixed(2)} mm`);
  return {
    surface,
    margin,
    maxOver,
    maxUnder,
    volume,
    total,
    autoFail,
    pass: total >= p.pass && autoFail.length === 0,
  };
}

export function cleanParams(raw: unknown): Params {
  const out = { ...DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  const limits: Record<keyof Params, [number, number]> = {
    tol: [0.05, 1],
    pass: [0, 100],
    wSurface: [0, 100],
    wMargin: [0, 100],
    wOver: [0, 100],
    wUnder: [0, 100],
    failOver: [0.1, 3],
    failUnder: [0.1, 3],
  };
  for (const key of Object.keys(limits) as (keyof Params)[]) {
    const v = Number((raw as Record<string, unknown>)[key]);
    if (Number.isFinite(v)) out[key] = Math.min(limits[key][1], Math.max(limits[key][0], v));
  }
  return out;
}
