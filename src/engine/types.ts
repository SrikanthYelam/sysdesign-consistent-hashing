import type { RebalanceDiff, Ring } from '../hashing';

export type RoutingMode = 'ring' | 'modulo';
export type NodeStatus = 'up' | 'down';

export const MIN_VNODES = 1;
export const MAX_VNODES = 64;
export const DEFAULT_VNODES = 12;
/** One per validated color slot; a ninth node would need an ambiguous color. */
export const MAX_NODES = 8;
export const MAX_KEYS = 500;

export interface CacheNode {
  readonly id: string;
  /** A crashed node is 'down': still listed, but it owns no hash range. */
  readonly status: NodeStatus;
}

export interface CachedKey {
  readonly key: string;
  readonly hash: number;
  readonly ownerId: string;
  /** The value died with a crashed node, so the next read misses and refills. */
  readonly cold: boolean;
}

export type ChangeKind = 'add' | 'remove' | 'crash' | 'recover' | 'vnodes';

/** A topology change, evaluated under both strategies for the same keys. */
export interface ClusterChange {
  readonly kind: ChangeKind;
  readonly label: string;
  readonly diff: Readonly<Record<RoutingMode, RebalanceDiff>>;
}

/** Immutable view of the cluster. A new object is produced on every change. */
export interface ClusterSnapshot {
  readonly mode: RoutingMode;
  readonly vnodesPerNode: number;
  readonly nodes: readonly CacheNode[];
  /** Ids of 'up' nodes in bucket order: modulo routes to activeNodeIds[hash % N]. */
  readonly activeNodeIds: readonly string[];
  readonly ring: Ring;
  readonly keys: readonly CachedKey[];
  readonly lastChange: ClusterChange | null;
  /** Increments whenever placement may have changed (topology, vnodes, mode, reset). */
  readonly placementVersion: number;
}

export type OperationOutcome =
  | 'stored'
  | 'updated'
  | 'hit'
  /** Key is known but its value was lost in a crash; it has been refilled. */
  | 'miss-refilled'
  /** Key was never cached. */
  | 'absent';

export interface OperationResult {
  readonly op: 'GET' | 'SET';
  readonly key: string;
  readonly hash: number;
  readonly ownerId: string;
  readonly outcome: OperationOutcome;
}

export interface NodeHealth {
  readonly nodeId: string;
  readonly status: NodeStatus;
  readonly latencyMs: number;
  readonly checkedAt: string;
}

/** Classic N/R/W settings. R + W > N makes read and write quorums overlap. */
export interface QuorumOptions {
  readonly replicationFactor: number;
  readonly requiredAcks: number;
}

export interface QuorumResult extends OperationResult {
  readonly replicas: readonly string[];
  readonly ackedBy: readonly string[];
  readonly quorumMet: boolean;
}

/** Thrown (as a rejection) when a command is invalid for the current state. */
export class ClusterError extends Error {
  override readonly name = 'ClusterError';
}
