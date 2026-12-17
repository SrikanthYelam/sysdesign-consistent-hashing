import { expect, it } from 'vitest';
import { buildRing, hashKey, lookupModuloReplicas, lookupReplicas, lookupRing, vnodeLabel } from './index';

/**
 * Placement contract shared with the .NET backend. backend/tests reads the same
 * file, so both sides must agree on every owner. After an intentional change,
 * regenerate it with `npx vitest run -u` and update the backend to match.
 */
it('matches the placement fixture shared with the backend', async () => {
  const nodes = ['Node-A', 'Node-B', 'Node-C', 'Node-D', 'Node-E'];
  const vnodesPerNode = 12;
  const ring = buildRing(nodes, vnodesPerNode);
  const keys = ['a', 'ab', 'abc', 'abcd', 'héllo', '日本語', '🔑:1', ...Array.from({ length: 200 }, (_, i) => `user:${i}`)];
  const cases = keys.map((key) => {
    const hash = hashKey(key);
    const { point } = lookupRing(ring, hash)!;
    return {
      key,
      hash,
      vnode: vnodeLabel(point.nodeId, point.vnodeIndex),
      ringReplicas: lookupReplicas(ring, hash, 3),
      moduloReplicas: lookupModuloReplicas(nodes, hash, 3),
    };
  });
  const lines = cases.map((c) => `    ${JSON.stringify(c)}`).join(',\n');
  const json = `{\n  "nodes": ${JSON.stringify(nodes)},\n  "vnodesPerNode": ${vnodesPerNode},\n  "cases": [\n${lines}\n  ]\n}\n`;
  await expect(json).toMatchFileSnapshot('../../fixtures/placement.json');
});
