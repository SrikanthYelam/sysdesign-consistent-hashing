import type { RebalanceDiff, Ring } from '../hashing';

export type RoutingMode = 'ring' | 'modulo';
/**
 * 'suspect': failing health checks but still on the ring (live cluster only).
 * 'down': crashed and off the ring.
 */
export type NodeStatus = 'up' | 'suspect' | 'down';

export const MIN_VNODES = 1;
export const MAX_VNODES = 64;
export const DEFAULT_VNODES = 12;
/** One per validated color slot; a ninth node would need an ambiguous color. */
export const MAX_NODES = 8;
export const MAX_KEYS = 500;

export interface CacheNode {
  readonly id: string;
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
  /** Ids of nodes that are not down, in bucket order: modulo routes to activeNodeIds[hash % N]. */
  readonly activeNodeIds: readonly string[];
  readonly ring: Ring;
  readonly keys: readonly CachedKey[];
  readonly lastChange: ClusterChange | null;
  /** Increments whenever placement may have changed (topology, vnodes, mode, reset). */
  readonly placementVersion: number;
  readonly maxNodes: number;
  /** Absent when the engine keeps a single copy of each key. */
  readonly replication?: ReplicationSettings;
}

export type OperationOutcome =
  | 'stored'
  | 'updated'
  | 'hit'
  /** Key is known but its value was lost in a crash; it has been refilled. */
  | 'miss-refilled'
  /** Too few replicas answered, so the database was read instead (live cluster only). */
  | 'unreachable'
  /** Key was never cached. */
  | 'absent';

export interface OperationResult {
  readonly op: 'GET' | 'SET';
  readonly key: string;
  readonly hash: number;
  readonly ownerId: string;
  readonly outcome: OperationOutcome;
  // Only a live cluster reports these.
  readonly replicas?: readonly string[];
  readonly ackedBy?: readonly string[];
  readonly quorumMet?: boolean;
  readonly latencyMs?: number;
}

/** N copies, R reads and W writes. R + W > N makes read and write quorums overlap. */
export interface ReplicationSettings {
  readonly replicas: number;
  readonly readQuorum: number;
  readonly writeQuorum: number;
}

/** Rates and latencies cover the last second; hits and misses count from the last reset. */
export interface TelemetrySample {
  readonly readsPerSecond: number;
  readonly databaseReadsPerSecond: number;
  readonly p50Ms: number | null;
  readonly p99Ms: number | null;
  readonly hits: number;
  readonly misses: number;
  /** From the last crashed node's last good health check until it left the ring. */
  readonly lastDetectionMs: number | null;
}

export interface LiveStatus {
  readonly connected: boolean;
  readonly sample: TelemetrySample | null;
}

/** Separate from the cluster snapshot, so one-second updates don't redraw the ring. */
export interface LiveTelemetry {
  getSnapshot(): LiveStatus;
  subscribe(listener: () => void): () => void;
}

/** Thrown (as a rejection) when a command is invalid for the current state. */
export class ClusterError extends Error {
  override readonly name = 'ClusterError';
}
