import { HASH_SPACE, clockwiseDistance, type Ring } from '../hashing';
import type { ClusterSnapshot } from '../engine';

/** SVG user units. 0 is at 12 o'clock and hashes increase clockwise. */
export const VIEW = 760;
export const CENTER = VIEW / 2;
export const RING_R = 252;
export const MARKER_R = 306;
export const MARKER_SIZE = 17;
const KEY_OUTER_R = 230;
const KEY_LANE_STEP = 10;
const KEY_LANES = 8;
const KEY_SPACING = 10;

export interface Point {
  readonly x: number;
  readonly y: number;
}

export const CLIENT: Point = { x: CENTER, y: CENTER };

export const toAngle = (hash: number) => (hash / HASH_SPACE) * 360;

export function polar(radius: number, angle: number): Point {
  const rad = ((angle - 90) * Math.PI) / 180;
  return { x: CENTER + radius * Math.cos(rad), y: CENTER + radius * Math.sin(rad) };
}

export const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

/** Clockwise arc starting at `start` degrees and covering `sweep` degrees. */
export function arcPath(radius: number, start: number, sweep: number): string {
  // SVG cannot draw a 360 degree arc in one command.
  const span = Math.min(sweep, 359.99);
  const a = polar(radius, start);
  const b = polar(radius, start + span);
  return `M ${a.x} ${a.y} A ${radius} ${radius} 0 ${span > 180 ? 1 : 0} 1 ${b.x} ${b.y}`;
}

export interface OwnedArc {
  readonly nodeId: string;
  readonly path: string;
}

/** Each point owns the arc from its predecessor (exclusive) up to itself. */
export function ownedArcs(ring: Ring): OwnedArc[] {
  return ring.map((point, i) => {
    const previous = ring[(i - 1 + ring.length) % ring.length]!;
    const sweep = ring.length === 1 ? 360 : toAngle(clockwiseDistance(previous.hash, point.hash));
    return { nodeId: point.nodeId, path: arcPath(RING_R, toAngle(previous.hash), sweep) };
  });
}

/** Stack keys that would overlap into lanes toward the centre. Angles stay exact. */
export function layoutKeys(keys: readonly { key: string; hash: number }[]): Map<string, Point> {
  const lastAngle = new Array<number>(KEY_LANES).fill(-Infinity);
  const firstAngle = new Array<number>(KEY_LANES).fill(Infinity);
  const positions = new Map<string, Point>();
  for (const { key, hash } of [...keys].sort((a, b) => a.hash - b.hash)) {
    const angle = toAngle(hash);
    let lane = lastAngle.findIndex((last, i) => {
      const gap = (KEY_SPACING / (KEY_OUTER_R - i * KEY_LANE_STEP)) * (180 / Math.PI);
      return angle - last >= gap && firstAngle[i]! + 360 - angle >= gap;
    });
    // All lanes are full here: reuse the one whose last key is furthest away.
    if (lane === -1) lane = lastAngle.indexOf(Math.min(...lastAngle));
    lastAngle[lane] = angle;
    firstAngle[lane] = Math.min(firstAngle[lane]!, angle);
    positions.set(key, polar(KEY_OUTER_R - lane * KEY_LANE_STEP, angle));
  }
  return positions;
}

/** Nudge angles apart until neighbours are at least `minGap` degrees from each other. */
export function spreadAngles(angles: readonly number[], minGap: number): number[] {
  const items = angles.map((angle, i) => ({ angle, i })).sort((a, b) => a.angle - b.angle);
  if (items.length > 1) {
    for (let pass = 0; pass < 100; pass++) {
      let moved = false;
      items.forEach((a, n) => {
        const b = items[(n + 1) % items.length]!;
        const gap = b.angle - a.angle + (n === items.length - 1 ? 360 : 0);
        if (gap < minGap - 0.01) {
          const push = (minGap - gap) / 2;
          a.angle -= push;
          b.angle += push;
          moved = true;
        }
      });
      if (!moved) break;
    }
  }
  const result = new Array<number>(angles.length);
  for (const { angle, i } of items) result[i] = angle;
  return result;
}

export interface MarkerLayout {
  readonly position: Point;
  /** Where the leader line touches the ring; null in modulo mode. */
  readonly anchor: Point | null;
}

/**
 * Ring mode: each server sits beside its virtual node #0.
 * Modulo mode: servers are evenly spaced buckets, because position means nothing.
 * `firstVnodeHash` is passed in since crashed nodes are not on the ring.
 */
export function layoutMarkers(
  { mode, nodes }: Pick<ClusterSnapshot, 'mode' | 'nodes'>,
  firstVnodeHash: (nodeId: string) => number,
): Map<string, MarkerLayout> {
  const exact = nodes.map((n, i) =>
    mode === 'ring' ? toAngle(firstVnodeHash(n.id)) : ((i + 0.5) * 360) / nodes.length,
  );
  const spread = mode === 'ring' ? spreadAngles(exact, 8) : exact;
  return new Map(
    nodes.map((n, i) => [
      n.id,
      {
        position: polar(MARKER_R, spread[i]!),
        anchor: mode === 'ring' ? polar(RING_R + 18, exact[i]!) : null,
      },
    ]),
  );
}
