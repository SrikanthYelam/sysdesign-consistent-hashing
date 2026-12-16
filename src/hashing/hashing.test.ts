import { describe, expect, it } from 'vitest';
import {
  HASH_SPACE, buildRing, diffOwnership, evennessCurve, hashKey, hashSpaceShare, lookupModulo,
  lookupReplicas, lookupRing, lowerBound, murmur3, peakToFair, type Ring, type SearchStep,
} from './index';

const ringOf = (...hashes: number[]): Ring =>
  hashes.map((hash, i) => ({ hash, nodeId: `N${i}`, vnodeIndex: 0 }));
const keys = Array.from({ length: 5000 }, (_, i) => `user:${i}`);
const own = (locate: (hash: number) => string) => new Map(keys.map((k) => [k, locate(hashKey(k))]));

describe('murmur3', () => {
  it.each([
    ['', 0, 0],
    ['', 1, 0x514e28b7],
    ['hello', 0, 0x248bfa47],
    ['hello, world', 0, 0x149bbb7f],
    ['The quick brown fox jumps over the lazy dog', 0, 0x2e4ff723],
  ])('matches the reference vector for %j', (input, seed, expected) => {
    expect(murmur3(input, seed)).toBe(expected);
  });
});

describe('ring lookup', () => {
  const ring = ringOf(100, 200, 300);

  it('finds the first point at or above the hash', () => {
    expect(lookupRing(ring, 150)).toMatchObject({ index: 1, wrapped: false });
    expect(lookupRing(ring, 200)).toMatchObject({ index: 1, wrapped: false });
    expect(lookupRing(ring, 0)).toMatchObject({ index: 0, wrapped: false });
  });

  it('wraps past the last point back to index 0', () => {
    expect(lookupRing(ring, 301)).toMatchObject({ index: 0, wrapped: true });
    expect(lookupRing(ring, HASH_SPACE - 1)).toMatchObject({ index: 0, wrapped: true });
  });

  it('returns null for an empty ring', () => expect(lookupRing([], 5)).toBeNull());

  it('agrees with a linear scan and stays logarithmic', () => {
    const big = buildRing(['A', 'B', 'C', 'D'], 64);
    for (const key of keys.slice(0, 500)) {
      const hash = hashKey(key);
      const steps: SearchStep[] = [];
      const linear = big.findIndex((p) => p.hash >= hash);
      expect(lowerBound(big, hash, steps)).toBe(linear === -1 ? big.length : linear);
      expect(steps.length).toBeLessThanOrEqual(Math.ceil(Math.log2(big.length + 1)));
    }
  });

  it('is independent of node input order', () => {
    expect(buildRing(['A', 'B', 'C'], 16)).toEqual(buildRing(['C', 'A', 'B'], 16));
  });

  it('lists distinct physical replicas, primary first', () => {
    const r = buildRing(['A', 'B', 'C'], 32);
    const replicas = lookupReplicas(r, 12345, 3);
    expect(replicas[0]).toBe(lookupRing(r, 12345)!.point.nodeId);
    expect(new Set(replicas).size).toBe(3);
    expect(lookupReplicas(r, 12345, 9)).toHaveLength(3);
  });
});

describe('rebalancing', () => {
  const before = ['A', 'B', 'C', 'D'];
  const after = [...before, 'E'];

  it('ring: keys only ever move TO an added node', () => {
    const [r1, r2] = [buildRing(before, 64), buildRing(after, 64)];
    const diff = diffOwnership(
      own((h) => lookupRing(r1, h)!.point.nodeId),
      own((h) => lookupRing(r2, h)!.point.nodeId),
    );
    expect(diff.moved.every((m) => m.to === 'E')).toBe(true);
    expect(diff.moved.length / diff.total).toBeLessThan(0.35); // ideal 1/5
    expect(diff.moved.length + diff.stayed).toBe(diff.total);
  });

  it('modulo: about N/(N+1) of keys move', () => {
    const diff = diffOwnership(own((h) => lookupModulo(before, h)!), own((h) => lookupModulo(after, h)!));
    expect(diff.moved.length / diff.total).toBeCloseTo(0.8, 1);
  });
});

describe('distribution', () => {
  it('hash-space shares sum to 1', () => {
    for (const ring of [buildRing(['A'], 1), buildRing(['A', 'B', 'C'], 12)]) {
      expect([...hashSpaceShare(ring).values()].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    }
  });

  it('more vnodes means a more even ring', () => {
    const curve = evennessCurve(['Node-A', 'Node-B', 'Node-C'], 64);
    expect(curve).toHaveLength(64);
    expect(curve[63]!).toBeLessThan(curve[0]!);
  });

  it('peakToFair is 1 when even or empty', () => {
    expect(peakToFair([5, 5, 5])).toBe(1);
    expect(peakToFair([0, 0])).toBe(1);
    expect(peakToFair([10, 0])).toBe(2);
  });
});
