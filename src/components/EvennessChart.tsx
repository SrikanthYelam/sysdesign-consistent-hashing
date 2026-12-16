import { useMemo } from 'react';
import { evennessCurve } from '../hashing';
import { MAX_VNODES } from '../engine';

const W = 260;
const H = 64;
const PAD = 5;

/** Peak-to-fair hash-space ratio at every vnode count for the current nodes. */
export function EvennessChart({ nodeIds, vnodes }: { nodeIds: readonly string[]; vnodes: number }) {
  const curve = useMemo(() => evennessCurve(nodeIds, MAX_VNODES), [nodeIds]);
  const top = Math.max(1.5, ...curve);
  const x = (count: number) => PAD + ((count - 1) / (MAX_VNODES - 1)) * (W - 2 * PAD);
  const y = (ratio: number) => H - PAD - ((ratio - 1) / (top - 1)) * (H - 2 * PAD);
  const current = curve[vnodes - 1]!;

  return (
    <figure className="mt-3">
      <figcaption className="flex justify-between gap-2 text-xs text-slate-400">
        <span>Busiest node vs fair share of the ring</span>
        <span className="font-mono text-slate-100 tabular-nums">{current.toFixed(2)}×</span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="mt-1 w-full"
        role="img"
        aria-label={`With ${vnodes} virtual nodes the busiest node owns ${current.toFixed(2)} times its fair share. With 1 it would be ${curve[0]!.toFixed(2)}, with ${MAX_VNODES}, ${curve[MAX_VNODES - 1]!.toFixed(2)}.`}
      >
        <line x1={PAD} x2={W - PAD} y1={y(1)} y2={y(1)} className="stroke-slate-600" strokeDasharray="3 3" />
        <line x1={x(vnodes)} x2={x(vnodes)} y1={0} y2={H} className="stroke-slate-600" />
        <polyline
          points={curve.map((ratio, i) => `${x(i + 1)},${y(ratio)}`).join(' ')}
          fill="none"
          className="stroke-slate-300"
          strokeWidth={2}
          strokeLinejoin="round"
        />
        <circle cx={x(vnodes)} cy={y(current)} r={4.5} className="fill-white stroke-slate-950" strokeWidth={2} />
      </svg>
      <p className="text-xs text-slate-400">Dashed line: perfectly even (1.00×)</p>
    </figure>
  );
}
