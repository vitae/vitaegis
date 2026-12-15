import { SPOT, breakevens, pnlAt, range, type Example } from '@/lib/ibkr-whitepaper';

const W = 320;
const H = 170;
const PAD = { l: 44, r: 10, t: 12, b: 26 };
const LO = 565;
const HI = 655;

/** One structure's profit at expiry, drawn from the same payoff math as the engine. */
export default function Payoff({ e }: { e: Example }) {
  const xs = Array.from({ length: 181 }, (_, i) => LO + ((HI - LO) * i) / 180);
  const ys = xs.map((s) => pnlAt(e, s));
  const { maxLoss, maxGain } = range(e);
  const top = Math.max(maxGain ?? Math.max(...ys), 50);
  const bottom = -Math.max(maxLoss, 50);
  const x = (s: number) => PAD.l + ((s - LO) / (HI - LO)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + ((top - v) / (top - bottom)) * (H - PAD.t - PAD.b);
  const line = xs.map((s, i) => `${x(s).toFixed(1)},${y(ys[i]).toFixed(1)}`).join(' ');
  const zero = y(0);
  const gain = `${x(LO)},${zero} ${xs.map((s, i) => `${x(s).toFixed(1)},${Math.min(y(ys[i]), zero).toFixed(1)}`).join(' ')} ${x(HI)},${zero}`;
  const loss = `${x(LO)},${zero} ${xs.map((s, i) => `${x(s).toFixed(1)},${Math.max(y(ys[i]), zero).toFixed(1)}`).join(' ')} ${x(HI)},${zero}`;
  const strikes = [...new Set(e.legs.map((l) => l.strike))];

  return (
    <figure className="border border-vitae-green/30 bg-black p-3">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-bold text-white">{e.name}</span>
        <span className="text-xs text-vitae-gray">
          {e.price < 0 ? `${Math.abs(e.price).toFixed(2)} credit` : `${e.price.toFixed(2)} debit`}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="mt-2 w-full"
        role="img"
        aria-label={`${e.name} profit at expiry`}
      >
        <polygon points={gain} fill="rgba(0,255,0,0.14)" />
        <polygon points={loss} fill="rgba(255,0,0,0.16)" />
        <line
          x1={PAD.l}
          x2={W - PAD.r}
          y1={zero}
          y2={zero}
          stroke="rgba(255,255,255,0.35)"
          strokeWidth={1}
        />
        {strikes.map((k) => (
          <g key={k}>
            <line
              x1={x(k)}
              x2={x(k)}
              y1={PAD.t}
              y2={H - PAD.b}
              stroke="rgba(255,255,255,0.12)"
              strokeDasharray="2 3"
            />
            <text x={x(k)} y={H - 8} fill="#808080" fontSize={9} textAnchor="middle">
              {k}
            </text>
          </g>
        ))}
        <line
          x1={x(SPOT)}
          x2={x(SPOT)}
          y1={PAD.t}
          y2={H - PAD.b}
          stroke="#00ffff"
          strokeWidth={1}
        />
        <text x={x(SPOT) + 3} y={PAD.t + 8} fill="#00ffff" fontSize={9}>
          spot {SPOT}
        </text>
        <polyline points={line} fill="none" stroke="#00ff00" strokeWidth={1.8} />
        <text x={PAD.l - 4} y={y(top) + 4} fill="#00ff00" fontSize={9} textAnchor="end">
          {maxGain === null ? '+∞' : `+$${Math.round(top)}`}
        </text>
        <text x={PAD.l - 4} y={y(bottom) + 3} fill="#ff0000" fontSize={9} textAnchor="end">
          −${Math.round(maxLoss)}
        </text>
        <text x={PAD.l - 4} y={zero + 3} fill="#808080" fontSize={9} textAnchor="end">
          0
        </text>
      </svg>
      <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
        <div>
          <dt className="text-vitae-gray">max loss</dt>
          <dd className="text-vitae-red">−${maxLoss.toFixed(0)}</dd>
        </div>
        <div>
          <dt className="text-vitae-gray">max gain</dt>
          <dd className="text-vitae-green">
            {maxGain === null ? 'open' : `+$${maxGain.toFixed(0)}`}
          </dd>
        </div>
        <div>
          <dt className="text-vitae-gray">breakeven</dt>
          <dd className="text-white">{breakevens(e).join(' / ') || '—'}</dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-white/65">{e.when}</p>
    </figure>
  );
}
