// /ibkr/whitepaper: the worked examples, computed the same way the Rust engine computes them
// (vitae/ibkr, ibkr-options-bot/src/domain/intent.rs and src/ibkr/execution.rs).

export interface PaperLeg {
  right: 'call' | 'put';
  strike: number;
  /** Per spread: positive buys, negative sells. */
  contracts: number;
}

export interface Example {
  id: string;
  name: string;
  legs: PaperLeg[];
  /** Net per share: positive debit paid, negative credit received. */
  price: number;
  when: string;
}

export const SPOT = 610;

export const EXAMPLES: Example[] = [
  {
    id: 'bull-put',
    name: 'Bull put spread',
    legs: [
      { right: 'put', strike: 600, contracts: -1 },
      { right: 'put', strike: 595, contracts: 1 },
    ],
    price: -1.5,
    when: 'Uptrend, implied vol above realized: sell premium below the market with a floor.',
  },
  {
    id: 'iron-condor',
    name: 'Iron condor',
    legs: [
      { right: 'put', strike: 580, contracts: 1 },
      { right: 'put', strike: 585, contracts: -1 },
      { right: 'call', strike: 635, contracts: -1 },
      { right: 'call', strike: 640, contracts: 1 },
    ],
    price: -1.75,
    when: 'Range-bound, rich implied vol: collect premium on both sides, capped both sides.',
  },
  {
    id: 'butterfly',
    name: 'Call butterfly',
    legs: [
      { right: 'call', strike: 605, contracts: 1 },
      { right: 'call', strike: 615, contracts: -2 },
      { right: 'call', strike: 625, contracts: 1 },
    ],
    price: 2.2,
    when: 'A target price by expiry, cheap vol: small debit, big payout if it pins the middle.',
  },
  {
    id: 'long-call',
    name: 'Long call',
    legs: [{ right: 'call', strike: 615, contracts: 1 }],
    price: 6.4,
    when: 'Strong trend, compressed vol: buy the move, the debit is the whole risk.',
  },
];

export function valueAt(legs: PaperLeg[], spot: number): number {
  return legs.reduce((sum, l) => {
    const intrinsic =
      l.right === 'call' ? Math.max(spot - l.strike, 0) : Math.max(l.strike - spot, 0);
    return sum + l.contracts * intrinsic;
  }, 0);
}

/** Profit of one spread at expiry, in dollars (100 shares a contract). */
export function pnlAt(e: Example, spot: number): number {
  return Math.round((valueAt(e.legs, spot) - e.price) * 100 * 100) / 100;
}

/** Worst and best case per spread in dollars, over a price range wide enough to cover every strike. */
export function range(e: Example): { maxLoss: number; maxGain: number | null } {
  const strikes = e.legs.map((l) => l.strike);
  const points = [0, ...strikes, Math.max(...strikes) * 3];
  const values = points.map((s) => pnlAt(e, s));
  const top = Math.max(...strikes);
  const rising = pnlAt(e, top + 10) > pnlAt(e, top) + 1e-9;
  return { maxLoss: -Math.min(...values), maxGain: rising ? null : Math.max(...values) };
}

export function breakevens(e: Example): number[] {
  const out: number[] = [];
  for (let s = 500; s < 720; s += 0.05) {
    const a = pnlAt(e, s);
    const b = pnlAt(e, s + 0.05);
    if ((a < 0 && b >= 0) || (a >= 0 && b < 0)) out.push(Math.round((s + 0.05) * 100) / 100);
  }
  return out;
}

/** Same sizing as the RiskGate: whole spreads that fit inside the per-trade cap. */
export function spreadsFor(allocated: number, pct: number, maxLossPerSpread: number): number {
  if (!(maxLossPerSpread > 0)) return 0;
  return Math.floor((allocated * pct) / maxLossPerSpread);
}

/** Same as walk_prices in the engine: mid toward the approved limit, never past natural. */
export function walkPrices(
  mid: number,
  natural: number,
  limit: number,
  steps: number,
  tick = 0.01,
): number[] {
  const round = (x: number) => Math.round(x / tick) * tick;
  const worst = Math.min(limit, natural);
  const start = Math.min(round(mid), worst);
  if (steps <= 1 || worst <= start) return [round(Math.min(worst, start))];
  const out: number[] = [];
  for (let i = 0; i < steps; i++) {
    const p =
      i + 1 === steps
        ? Math.floor(worst / tick + 1e-9) * tick
        : Math.min(round(start + ((worst - start) * i) / (steps - 1)), worst);
    const r = Math.round(p * 100) / 100;
    if (out.length === 0 || Math.abs(out[out.length - 1] - r) >= tick / 2) out.push(r);
  }
  return out;
}
