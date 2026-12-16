const PREFIXES = ['user', 'session', 'cart', 'product', 'feed', 'token'] as const;

/** Small seeded PRNG (mulberry32), so demos and tests are repeatable. */
function seededRandom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** `count` unique, realistic cache keys, none of which are in `existing`. */
export function generateKeys(count: number, existing: ReadonlySet<string>, seed: number): string[] {
  const random = seededRandom(seed);
  const keys = new Set<string>();
  while (keys.size < count) {
    const prefix = PREFIXES[Math.floor(random() * PREFIXES.length)]!;
    const key = `${prefix}:${Math.floor(1000 + random() * 9000)}`;
    if (!existing.has(key)) keys.add(key);
  }
  return [...keys];
}
