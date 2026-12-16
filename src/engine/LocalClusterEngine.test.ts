import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClusterError, LocalClusterEngine, MAX_KEYS, MAX_NODES, generateKeys } from './index';

let engine: LocalClusterEngine;
const snap = () => engine.getSnapshot();
beforeEach(() => {
  engine = new LocalClusterEngine();
});

describe('LocalClusterEngine', () => {
  it('starts with three nodes, 12 vnodes each and 40 keys', () => {
    expect(snap().activeNodeIds).toEqual(['Node-A', 'Node-B', 'Node-C']);
    expect(snap().ring).toHaveLength(36);
    expect(snap().keys).toHaveLength(40);
  });

  it('adding a node reports both strategies; ring keys move only to it', async () => {
    const id = await engine.addNode();
    const { diff } = snap().lastChange!;
    expect(id).toBe('Node-D');
    expect(diff.ring.moved.every((m) => m.to === id)).toBe(true);
    expect(diff.ring.moved.length).toBeLessThan(diff.modulo.moved.length);
    expect(diff.ring.moved.length + diff.ring.stayed).toBe(40);
  });

  it('crash then recover restores placement but leaves lost keys cold', async () => {
    const owners = () => snap().keys.map((k) => k.ownerId);
    const before = owners();
    const lost = snap().keys.filter((k) => k.ownerId === 'Node-A').map((k) => k.key);
    await engine.crashNode('Node-A');
    expect(snap().nodes).toHaveLength(3);
    expect(snap().activeNodeIds).toEqual(['Node-B', 'Node-C']);
    expect(snap().lastChange!.diff.ring.moved.map((m) => m.key)).toEqual(lost);
    await engine.recoverNode('Node-A');
    expect(owners()).toEqual(before);
    expect(snap().keys.filter((k) => k.cold).map((k) => k.key)).toEqual(lost);

    expect((await engine.get(lost[0]!)).outcome).toBe('miss-refilled');
    expect((await engine.get(lost[0]!)).outcome).toBe('hit');
  });

  it('planned removal hands keys over warm', async () => {
    await engine.removeNode('Node-B');
    expect(snap().keys.some((k) => k.cold)).toBe(false);
    expect(snap().nodes.map((n) => n.id)).toEqual(['Node-A', 'Node-C']);
    expect(await engine.addNode()).toBe('Node-B');
  });

  it('never loses the last active node, even when others are down', async () => {
    await engine.crashNode('Node-A');
    await engine.crashNode('Node-B');
    await expect(engine.crashNode('Node-C')).rejects.toBeInstanceOf(ClusterError);
    await expect(engine.removeNode('Node-C')).rejects.toBeInstanceOf(ClusterError);
    await engine.removeNode('Node-A');
    expect(snap().activeNodeIds).toEqual(['Node-C']);
  });

  it('enforces node, key, vnode and empty-key limits', async () => {
    while (snap().nodes.length < MAX_NODES) await engine.addNode();
    await expect(engine.addNode()).rejects.toBeInstanceOf(ClusterError);
    await expect(engine.putBatch(generateKeys(MAX_KEYS, new Set(), 2))).rejects.toBeInstanceOf(ClusterError);
    await expect(engine.setVnodesPerNode(65)).rejects.toBeInstanceOf(ClusterError);
    await expect(engine.put('  ')).rejects.toBeInstanceOf(ClusterError);
    expect(snap().keys).toHaveLength(40);
  });

  it('measures a vnode drag from where it began', async () => {
    await engine.setVnodesPerNode(13);
    await engine.setVnodesPerNode(20, { continuing: true });
    await engine.setVnodesPerNode(12, { continuing: true });
    expect(snap().lastChange!.label).toBe('Vnodes 12 → 12');
    expect(snap().lastChange!.diff.ring.moved).toHaveLength(0);
    await engine.setVnodesPerNode(13);
    expect(snap().lastChange!.label).toBe('Vnodes 12 → 13');
  });

  it('distinguishes stored, updated and absent keys', async () => {
    expect((await engine.get('user:1')).outcome).toBe('absent');
    expect((await engine.put(' user:1 ')).outcome).toBe('stored');
    expect((await engine.put('user:1')).outcome).toBe('updated');
    expect(snap().keys).toHaveLength(41);
  });

  it('routes by remainder in modulo mode, and reset keeps the mode', async () => {
    await engine.setMode('modulo');
    const { keys, activeNodeIds } = snap();
    expect(keys.every((k) => k.ownerId === activeNodeIds[k.hash % 3])).toBe(true);
    await engine.addNode();
    await engine.reset();
    expect(snap()).toMatchObject({ mode: 'modulo', lastChange: null });
    expect(snap().nodes).toHaveLength(3);
  });

  it('keeps a stable snapshot between changes and honours unsubscribe', async () => {
    const listener = vi.fn();
    const unsubscribe = engine.subscribe(listener);
    const first = snap();
    expect(snap()).toBe(first);
    await engine.addNode();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(snap()).not.toBe(first);
    unsubscribe();
    await engine.reset();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
