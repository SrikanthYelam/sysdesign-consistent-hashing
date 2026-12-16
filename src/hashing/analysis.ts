import { buildRing, hashSpaceShare } from './ring';

export interface KeyMove {
  readonly key: string;
  readonly from: string;
  readonly to: string;
}

export interface RebalanceDiff {
  readonly moved: readonly KeyMove[];
  readonly stayed: number;
  readonly total: number;
}

/** key -> owning node id */
export type Ownership = ReadonlyMap<string, string>;

/** Compare two ownership maps. Only keys present in both are counted. */
export function diffOwnership(before: Ownership, after: Ownership): RebalanceDiff {
  const moved: KeyMove[] = [];
  let total = 0;
  for (const [key, from] of before) {
    const to = after.get(key);
    if (to === undefined) continue;
    total++;
    if (to !== from) moved.push({ key, from, to });
  }
  return { moved, stayed: total - moved.length, total };
}

/**
 * Largest share relative to a perfectly fair share. 1 = even; 2 = the busiest
 * node carries twice what it should. `shares` may be counts or fractions.
 */
export function peakToFair(shares: readonly number[]): number {
  const sum = shares.reduce((a, b) => a + b, 0);
  return sum === 0 ? 1 : (Math.max(...shares) * shares.length) / sum;
}

/** Peak-to-fair hash-space ratio for every vnode count from 1 to `maxVnodes`. */
export function evennessCurve(nodeIds: readonly string[], maxVnodes: number): number[] {
  // Build the densest ring once. A ring with fewer vnodes is a subset of it, in the same order.
  const full = buildRing(nodeIds, maxVnodes);
  return Array.from({ length: maxVnodes }, (_, i) =>
    peakToFair([...hashSpaceShare(full.filter((p) => p.vnodeIndex <= i)).values()]),
  );
}
