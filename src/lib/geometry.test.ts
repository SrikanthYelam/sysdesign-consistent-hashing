import { describe, expect, it } from 'vitest';
import { HASH_SPACE, hashKey } from '../hashing';
import { generateKeys } from '../engine';
import { CENTER, arcPath, layoutKeys, polar, spreadAngles, toAngle } from './geometry';

describe('geometry', () => {
  it('puts 0 at the top and increases clockwise', () => {
    expect(polar(100, toAngle(0))).toMatchObject({ x: CENTER, y: CENTER - 100 });
    expect(polar(100, toAngle(HASH_SPACE / 4)).x).toBeCloseTo(CENTER + 100);
  });

  it('uses the large-arc flag only beyond half a turn', () => {
    expect(arcPath(100, 0, 170)).toContain(' 0 0 1 ');
    expect(arcPath(100, 0, 190)).toContain(' 0 1 1 ');
  });

  it('spreads crowded markers, including across 0 degrees', () => {
    const spread = spreadAngles([359, 1, 2, 180], 8).map((a) => (a + 360) % 360).sort((a, b) => a - b);
    const gaps = spread.map((a, i) => (spread[(i + 1) % spread.length]! - a + 360) % 360);
    expect(Math.min(...gaps)).toBeGreaterThan(7.9);
  });

  it('keeps each key at its exact angle without overlaps at a typical count', () => {
    const keys = generateKeys(200, new Set(), 7).map((key) => ({ key, hash: hashKey(key) }));
    const points = [...layoutKeys(keys).values()];
    for (const { key, hash } of keys) {
      const p = layoutKeys(keys).get(key)!;
      const angle = (Math.atan2(p.x - CENTER, CENTER - p.y) * 180) / Math.PI;
      expect((angle + 360) % 360).toBeCloseTo(toAngle(hash), 6);
    }
    points.forEach((a, i) =>
      points.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(8.8)),
    );
  });
});
