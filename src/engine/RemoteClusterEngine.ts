import { hashKey, lookupModuloReplicas, lookupReplicas } from '../hashing';
import type { ICacheClusterEngine } from './ICacheClusterEngine';
import {
  ClusterError, type ClusterSnapshot, type LiveStatus, type OperationResult, type ReplicationSettings,
  type RoutingMode, type TelemetrySample,
} from './types';

type RemoteSnapshot = ClusterSnapshot & { readonly revision: number };
type Reply<T = unknown> = T & { readonly revision: number };

const RETRY_MS = 1000;
const CATCH_UP_MS = 2000;

/**
 * Cluster run by the backend service. Commands go over HTTP. Snapshots and
 * telemetry arrive as server-sent events, so changes the service makes by
 * itself, such as taking a dead node off the ring, show up the same way.
 */
export class RemoteClusterEngine implements ICacheClusterEngine {
  private source: EventSource | null = null;
  private disposed = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private snapshot: RemoteSnapshot | null = null;
  private live: LiveStatus = { connected: false, sample: null };
  private readonly snapshotListeners = new Set<() => void>();
  private readonly liveListeners = new Set<() => void>();
  private pendingVnodes: { count: number; continuing: boolean } | null = null;
  private vnodesRequest: Promise<void> | null = null;

  readonly telemetry = {
    getSnapshot: (): LiveStatus => this.live,
    subscribe: (listener: () => void) => subscribeTo(this.liveListeners, listener),
  };

  private constructor(private readonly baseUrl: string) {}

  /**
   * Resolves once the first snapshot has arrived. Retries while the service starts,
   * and rejects with ClusterError if nothing arrives within `timeoutMs`.
   */
  static async connect(baseUrl: string, { timeoutMs = 4000 } = {}): Promise<RemoteClusterEngine> {
    const engine = new RemoteClusterEngine(baseUrl.replace(/\/$/, ''));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stop();
        engine.dispose();
        reject(new ClusterError('The cluster service can’t be reached.'));
      }, timeoutMs);
      const stop = engine.subscribe(() => {
        stop();
        clearTimeout(timer);
        resolve();
      });
      engine.open();
    });
    return engine;
  }

  getSnapshot(): ClusterSnapshot {
    if (!this.snapshot) throw new Error('RemoteClusterEngine is used before connect() has finished.');
    return this.snapshot;
  }

  subscribe(listener: () => void) {
    return subscribeTo(this.snapshotListeners, listener);
  }

  async setMode(mode: RoutingMode) {
    await this.send('PUT', '/mode', { mode });
  }

  /** A drag produces values faster than keys can be moved, so only the latest waiting one is sent. */
  setVnodesPerNode(count: number, { continuing = false }: { continuing?: boolean } = {}): Promise<void> {
    // Merging with a waiting step that began a drag must still begin one.
    this.pendingVnodes = { count, continuing: continuing && (this.pendingVnodes?.continuing ?? true) };
    this.vnodesRequest ??= this.drainVnodes().finally(() => (this.vnodesRequest = null));
    return this.vnodesRequest;
  }

  private async drainVnodes() {
    while (this.pendingVnodes) {
      const next = this.pendingVnodes;
      this.pendingVnodes = null;
      await this.send('PUT', '/vnodes', next);
    }
  }

  async setReplication(settings: ReplicationSettings) {
    await this.send('PUT', '/replication', settings);
  }

  async addNode() {
    return (await this.send<{ nodeId: string }>('POST', '/nodes')).nodeId;
  }

  async removeNode(nodeId: string) {
    await this.send('DELETE', `/nodes/${encodeURIComponent(nodeId)}`);
  }

  async crashNode(nodeId: string) {
    await this.send('POST', `/nodes/${encodeURIComponent(nodeId)}/crash`);
  }

  async recoverNode(nodeId: string) {
    await this.send('POST', `/nodes/${encodeURIComponent(nodeId)}/recover`);
  }

  async reset() {
    await this.send('POST', '/reset');
  }

  async get(key: string) {
    return (await this.send<{ result: OperationResult }>('GET', `/cache?key=${encodeURIComponent(key)}`)).result;
  }

  async put(key: string) {
    return (await this.putBatch([key]))[0]!;
  }

  async putBatch(keys: readonly string[]) {
    return (await this.send<{ results: readonly OperationResult[] }>('PUT', '/cache', { keys })).results;
  }

  async getReplicas(key: string, count: number) {
    const { mode, ring, activeNodeIds } = this.getSnapshot();
    return mode === 'ring'
      ? lookupReplicas(ring, hashKey(key), count)
      : lookupModuloReplicas(activeNodeIds, hashKey(key), count);
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.retryTimer);
    this.source?.close();
  }

  private open() {
    if (this.disposed) return;
    const source = new EventSource(`${this.baseUrl}/events`);
    this.source = source;
    source.addEventListener('snapshot', (event) => {
      this.snapshot = JSON.parse(event.data) as RemoteSnapshot;
      this.setLive({ connected: true });
      this.snapshotListeners.forEach((listener) => listener());
    });
    source.addEventListener('telemetry', (event) => {
      this.setLive({ sample: JSON.parse(event.data) as TelemetrySample });
    });
    source.onerror = () => {
      this.setLive({ connected: false });
      // The browser reconnects after a dropped stream, but gives up on an error reply
      // such as a 502 while the service restarts.
      if (source.readyState === EventSource.CLOSED) {
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => this.open(), RETRY_MS);
      }
    };
  }

  private setLive(change: Partial<LiveStatus>) {
    this.live = { ...this.live, ...change };
    this.liveListeners.forEach((listener) => listener());
  }

  private async send<T = unknown>(method: string, path: string, body?: unknown): Promise<Reply<T>> {
    let response: Response;
    try {
      response = await fetch(this.baseUrl + path, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ClusterError('The cluster service can’t be reached.');
    }
    if (!response.ok) {
      const problem = (await response.json().catch(() => null)) as { detail?: string } | null;
      throw new ClusterError(problem?.detail ?? `The cluster service answered with an error (${response.status}).`);
    }
    const reply = (await response.json()) as Reply<T>;
    await this.catchUp(reply.revision);
    return reply;
  }

  /** Wait until the event stream includes this command's effect, so callers can read getSnapshot(). */
  private catchUp(revision: number): Promise<void> {
    if ((this.snapshot?.revision ?? -1) >= revision) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        stop();
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, CATCH_UP_MS);
      const stop = this.subscribe(() => {
        if (this.snapshot!.revision >= revision) finish();
      });
    });
  }
}

function subscribeTo(listeners: Set<() => void>, listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
