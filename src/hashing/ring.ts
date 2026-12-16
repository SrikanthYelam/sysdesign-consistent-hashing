import { HASH_SPACE, hashKey } from './hash';

/** One virtual node: a position on the ring that belongs to a physical node. */
export interface RingPoint {
  readonly hash: number;
  readonly nodeId: string;
  readonly vnodeIndex: number;
}

/** Virtual nodes sorted by ascending hash. Treat as immutable. */
export type Ring = readonly RingPoint[];

export interface RingLookup {
  readonly point: RingPoint;
  readonly index: number;
  /** True when no point was at or above the hash, so the search restarted at 0. */
  readonly wrapped: boolean;
}

/** One iteration of the binary search, recorded so the UI can replay it. */
export interface SearchStep {
  readonly lo: number;
  readonly hi: number;
  readonly mid: number;
  readonly midHash: number;
  /** True when ring[mid].hash < target, i.e. the answer is to the right. */
  readonly goRight: boolean;
}

/** Label hashed to place a virtual node, e.g. "Node-A#3". */
export const vnodeLabel = (nodeId: string, vnodeIndex: number) => `${nodeId}#${vnodeIndex}`;

/** The `count` virtual nodes of one physical node (unsorted). */
export function generateVnodes(nodeId: string, count: number): RingPoint[] {
  return Array.from({ length: count }, (_, vnodeIndex) => ({
    hash: hashKey(vnodeLabel(nodeId, vnodeIndex)),
    nodeId,
    vnodeIndex,
  }));
}

/**
 * Build the sorted ring. O(V log V) for V = nodes x vnodes.
 * Equal hashes are ordered by node id, so every client that builds the ring
 * from the same membership agrees on the owner whatever the input order.
 */
export function buildRing(nodeIds: readonly string[], vnodesPerNode: number): Ring {
  return nodeIds
    .flatMap((id) => generateVnodes(id, vnodesPerNode))
    .sort((a, b) => a.hash - b.hash || (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0));
}

/**
 * Index of the first point whose hash is >= `hash`, or ring.length if none.
 * O(log V). Pass `steps` to record each iteration.
 */
export function lowerBound(ring: Ring, hash: number, steps?: SearchStep[]): number {
  let lo = 0;
  let hi = ring.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const midHash = ring[mid]!.hash;
    const goRight = midHash < hash;
    steps?.push({ lo, hi, mid, midHash, goRight });
    if (goRight) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Clockwise lookup: first point at or above `hash`, wrapping to ring[0]. */
export function lookupRing(ring: Ring, hash: number, steps?: SearchStep[]): RingLookup | null {
  if (ring.length === 0) return null;
  const found = lowerBound(ring, hash, steps);
  const wrapped = found === ring.length;
  const index = wrapped ? 0 : found;
  return { point: ring[index]!, index, wrapped };
}

/**
 * Replica preference list: walk clockwise from the owner collecting `count`
 * DISTINCT physical nodes, skipping further virtual nodes of ones already
 * chosen. The first entry is the primary owner.
 */
export function lookupReplicas(ring: Ring, hash: number, count: number): string[] {
  const start = lookupRing(ring, hash);
  if (!start) return [];
  const chosen = new Set<string>();
  for (let i = 0; i < ring.length && chosen.size < count; i++) {
    chosen.add(ring[(start.index + i) % ring.length]!.nodeId);
  }
  return [...chosen];
}

/** Clockwise distance from `from` to `to`, in [0, 2^32). */
export const clockwiseDistance = (from: number, to: number) => (to - from + HASH_SPACE) % HASH_SPACE;

/** Fraction (0-1) of the hash space each physical node owns. */
export function hashSpaceShare(ring: Ring): Map<string, number> {
  const share = new Map<string, number>();
  ring.forEach((point, i) => {
    const previous = ring[(i - 1 + ring.length) % ring.length]!;
    // A lone point owns the whole circle, although its distance to itself is 0.
    const arc = ring.length === 1 ? HASH_SPACE : clockwiseDistance(previous.hash, point.hash);
    share.set(point.nodeId, (share.get(point.nodeId) ?? 0) + arc / HASH_SPACE);
  });
  return share;
}
