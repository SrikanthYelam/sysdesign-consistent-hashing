import {
  buildRing, diffOwnership, hashKey, lookupModulo, lookupModuloReplicas, lookupReplicas, lookupRing,
  type Ring,
} from '../hashing';
import type { ICacheClusterEngine } from './ICacheClusterEngine';
import { generateKeys } from './keyGenerator';
import {
  ClusterError, DEFAULT_VNODES, MAX_KEYS, MAX_NODES, MAX_VNODES, MIN_VNODES,
  type CacheNode, type ChangeKind, type ClusterChange, type ClusterSnapshot, type OperationResult,
  type RoutingMode,
} from './types';

interface StoredKey {
  readonly key: string;
  readonly hash: number;
  readonly cold: boolean;
}

/** Source of truth. Everything else in a snapshot is derived from it. */
interface State {
  readonly mode: RoutingMode;
  readonly vnodes: number;
  readonly nodes: readonly CacheNode[];
  readonly keys: ReadonlyMap<string, StoredKey>;
}

const SEED_KEY_COUNT = 40;
const NODE_IDS = Array.from({ length: MAX_NODES }, (_, i) => `Node-${String.fromCharCode(65 + i)}`);

function initialState(mode: RoutingMode): State {
  return {
    mode,
    vnodes: DEFAULT_VNODES,
    nodes: NODE_IDS.slice(0, 3).map((id) => ({ id, status: 'up' })),
    keys: new Map(
      generateKeys(SEED_KEY_COUNT, new Set(), 1).map((key) => [key, { key, hash: hashKey(key), cold: false }]),
    ),
  };
}

const activeIds = (state: State) => state.nodes.filter((n) => n.status === 'up').map((n) => n.id);

/** At least one node is always up, so every key has an owner. */
function ownerOf(mode: RoutingMode, ring: Ring, active: readonly string[], hash: number): string {
  return mode === 'ring' ? lookupRing(ring, hash)!.point.nodeId : lookupModulo(active, hash)!;
}

function ownership(state: State, mode: RoutingMode): Map<string, string> {
  const active = activeIds(state);
  const ring = mode === 'ring' ? buildRing(active, state.vnodes) : [];
  return new Map([...state.keys.values()].map((k) => [k.key, ownerOf(mode, ring, active, k.hash)]));
}

/** In-memory cluster used by the simulator. No timers, network or DOM. */
export class LocalClusterEngine implements ICacheClusterEngine {
  private state = initialState('ring');
  private snapshot = this.derive(null, 0);
  private vnodeGestureStart: State | null = null;
  private readonly listeners = new Set<() => void>();

  getSnapshot = (): ClusterSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  async setMode(mode: RoutingMode) {
    if (mode === this.state.mode) return;
    // lastChange holds both strategies' results, so it stays valid for the new mode.
    this.publish({ ...this.state, mode }, this.snapshot.lastChange, true);
  }

  async setVnodesPerNode(count: number, options: { continuing?: boolean } = {}) {
    if (!Number.isInteger(count) || count < MIN_VNODES || count > MAX_VNODES) {
      throw new ClusterError(`Virtual nodes must be a whole number from ${MIN_VNODES} to ${MAX_VNODES}.`);
    }
    if (count === this.state.vnodes) return;
    const start = (options.continuing && this.vnodeGestureStart) || this.state;
    this.changeTopology({ ...this.state, vnodes: count }, 'vnodes', `Vnodes ${start.vnodes} → ${count}`, start);
    this.vnodeGestureStart = start;
  }

  async addNode() {
    const used = new Set(this.state.nodes.map((n) => n.id));
    const id = NODE_IDS.find((candidate) => !used.has(candidate));
    if (!id) throw new ClusterError(`The simulator supports up to ${MAX_NODES} nodes.`);
    const nodes = [...this.state.nodes, { id, status: 'up' as const }].sort((a, b) => (a.id < b.id ? -1 : 1));
    this.changeTopology({ ...this.state, nodes }, 'add', `Added ${id}`);
    return id;
  }

  async removeNode(nodeId: string) {
    const node = this.requireNode(nodeId);
    if (node.status === 'up') this.requireAnotherActive(nodeId);
    const nodes = this.state.nodes.filter((n) => n.id !== nodeId);
    this.changeTopology({ ...this.state, nodes }, 'remove', `Removed ${nodeId}`);
  }

  async crashNode(nodeId: string) {
    if (this.requireNode(nodeId).status === 'down') return;
    this.requireAnotherActive(nodeId);
    const lost = new Set(this.snapshot.keys.filter((k) => k.ownerId === nodeId).map((k) => k.key));
    const keys = new Map(
      [...this.state.keys].map(([key, stored]) => [key, lost.has(key) ? { ...stored, cold: true } : stored]),
    );
    this.changeTopology({ ...this.withStatus(nodeId, 'down'), keys }, 'crash', `${nodeId} crashed`);
  }

  async recoverNode(nodeId: string) {
    if (this.requireNode(nodeId).status === 'up') return;
    this.changeTopology(this.withStatus(nodeId, 'up'), 'recover', `${nodeId} recovered`);
  }

  async reset() {
    this.publish(initialState(this.state.mode), null, true);
  }

  async get(rawKey: string): Promise<OperationResult> {
    const key = normalizeKey(rawKey);
    const stored = this.state.keys.get(key);
    const outcome = !stored ? 'absent' : stored.cold ? 'miss-refilled' : 'hit';
    if (stored?.cold) this.storeKeys([key]);
    return { op: 'GET', ...this.locate(key), outcome };
  }

  async put(rawKey: string) {
    return (await this.putBatch([rawKey]))[0]!;
  }

  async putBatch(rawKeys: readonly string[]): Promise<readonly OperationResult[]> {
    const keys = rawKeys.map(normalizeKey);
    const existing = this.state.keys;
    const added = new Set(keys.filter((k) => !existing.has(k))).size;
    if (existing.size + added > MAX_KEYS) {
      throw new ClusterError(`The simulator holds up to ${MAX_KEYS} keys. Reset the cluster to start over.`);
    }
    this.storeKeys(keys);
    return keys.map((key) => ({
      op: 'SET', ...this.locate(key), outcome: existing.has(key) ? 'updated' : 'stored',
    }));
  }

  async getReplicas(key: string, count: number) {
    const { mode, ring, activeNodeIds } = this.snapshot;
    const hash = hashKey(normalizeKey(key));
    return mode === 'ring' ? lookupReplicas(ring, hash, count) : lookupModuloReplicas(activeNodeIds, hash, count);
  }

  private locate(key: string) {
    const hash = hashKey(key);
    const { mode, ring, activeNodeIds } = this.snapshot;
    return { key, hash, ownerId: ownerOf(mode, ring, activeNodeIds, hash) };
  }

  private storeKeys(keys: readonly string[]) {
    const next = new Map(this.state.keys);
    for (const key of keys) next.set(key, { key, hash: hashKey(key), cold: false });
    this.publish({ ...this.state, keys: next }, this.snapshot.lastChange, false);
  }

  private withStatus(nodeId: string, status: CacheNode['status']): State {
    return { ...this.state, nodes: this.state.nodes.map((n) => (n.id === nodeId ? { ...n, status } : n)) };
  }

  private requireNode(nodeId: string): CacheNode {
    const node = this.state.nodes.find((n) => n.id === nodeId);
    if (!node) throw new ClusterError(`${nodeId} is not in the cluster.`);
    return node;
  }

  private requireAnotherActive(nodeId: string) {
    if (!activeIds(this.state).some((id) => id !== nodeId)) {
      throw new ClusterError(`${nodeId} is the last active node, so its keys would have nowhere to go.`);
    }
  }

  private changeTopology(next: State, kind: ChangeKind, label: string, since: State = this.state) {
    const diff = (mode: RoutingMode) => diffOwnership(ownership(since, mode), ownership(next, mode));
    this.publish(next, { kind, label, diff: { ring: diff('ring'), modulo: diff('modulo') } }, true);
  }

  private publish(next: State, lastChange: ClusterChange | null, placementChanged: boolean) {
    this.state = next;
    if (placementChanged) this.vnodeGestureStart = null;
    this.snapshot = this.derive(lastChange, this.snapshot.placementVersion + (placementChanged ? 1 : 0));
    for (const listener of this.listeners) listener();
  }

  private derive(lastChange: ClusterChange | null, placementVersion: number): ClusterSnapshot {
    const { mode, vnodes, nodes, keys } = this.state;
    const activeNodeIds = activeIds(this.state);
    const ring = buildRing(activeNodeIds, vnodes);
    return {
      mode,
      vnodesPerNode: vnodes,
      nodes,
      activeNodeIds,
      ring,
      keys: [...keys.values()].map((k) => ({ ...k, ownerId: ownerOf(mode, ring, activeNodeIds, k.hash) })),
      lastChange,
      placementVersion,
      maxNodes: MAX_NODES,
    };
  }
}

function normalizeKey(raw: string): string {
  const key = raw.trim();
  if (!key) throw new ClusterError('Enter a key first, for example user:4092.');
  return key;
}
