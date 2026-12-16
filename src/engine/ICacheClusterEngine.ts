import type {
  ClusterSnapshot, NodeHealth, OperationResult, QuorumOptions, QuorumResult, RoutingMode,
} from './types';

/**
 * The only boundary between the UI and a cluster.
 *
 * Reads are synchronous snapshots plus a subscription (the contract of React's
 * useSyncExternalStore). Commands are async, so an implementation may run in
 * memory, or call a backend (for example ASP.NET Core + SignalR) and publish
 * a new snapshot when the server confirms. Commands reject with ClusterError.
 */
export interface ICacheClusterEngine {
  /** Must return the same reference until something changes. */
  getSnapshot(): ClusterSnapshot;
  /** Calls `listener` after every change; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;

  setMode(mode: RoutingMode): Promise<void>;
  /**
   * `continuing` marks a step of one gesture (a slider drag): the reported
   * migration is then measured from where the gesture began.
   */
  setVnodesPerNode(count: number, options?: { continuing?: boolean }): Promise<void>;

  /** Adds the next free node and returns its id. */
  addNode(): Promise<string>;
  /** Planned removal: keys are handed over to their new owners. */
  removeNode(nodeId: string): Promise<void>;
  /** Unplanned loss: the node stays listed as 'down' and its values are gone. */
  crashNode(nodeId: string): Promise<void>;
  recoverNode(nodeId: string): Promise<void>;
  /** Restore the initial nodes, vnode count and keys. Keeps the routing mode. */
  reset(): Promise<void>;

  get(key: string): Promise<OperationResult>;
  put(key: string): Promise<OperationResult>;
  putBatch(keys: readonly string[]): Promise<readonly OperationResult[]>;

  /** The first `count` distinct live nodes clockwise from the key, owner first. */
  getReplicas(key: string, count: number): Promise<readonly string[]>;

  // Optional extensions. Check for presence before use; LocalClusterEngine omits them.
  checkHealth?(): Promise<readonly NodeHealth[]>;
  quorumRead?(key: string, options: QuorumOptions): Promise<QuorumResult>;
  quorumWrite?(key: string, options: QuorumOptions): Promise<QuorumResult>;
  /** Release sockets or timers. */
  dispose?(): void;
}
