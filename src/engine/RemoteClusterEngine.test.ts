import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClusterError, LocalClusterEngine, RemoteClusterEngine } from './index';

class FakeEventSource extends EventTarget {
  static readonly CLOSED = 2;
  static last: FakeEventSource;
  static opened = 0;
  readyState = 1;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    super();
    FakeEventSource.last = this;
    FakeEventSource.opened++;
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  emit(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

const base = new LocalClusterEngine().getSnapshot();
const snapshot = (revision: number) => ({ ...base, revision });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn<typeof fetch>();

async function connect() {
  const connecting = RemoteClusterEngine.connect('/api/cluster/');
  FakeEventSource.last.emit('snapshot', snapshot(1));
  return connecting;
}

beforeEach(() => {
  FakeEventSource.opened = 0;
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', fetchMock.mockReset());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('connects with the first snapshot and publishes later ones', async () => {
  const engine = await connect();
  expect(FakeEventSource.last.url).toBe('/api/cluster/events');
  const listener = vi.fn();
  engine.subscribe(listener);
  FakeEventSource.last.emit('snapshot', snapshot(2));
  expect(listener).toHaveBeenCalledTimes(1);
  expect(engine.getSnapshot()).toMatchObject({ revision: 2 });
});

it('resolves a command only once the stream includes its effect', async () => {
  const engine = await connect();
  fetchMock.mockResolvedValue(reply({ nodeId: 'Node-D', revision: 3 }));
  const done = vi.fn();
  const adding = engine.addNode().then(done);
  FakeEventSource.last.emit('snapshot', snapshot(2));
  await new Promise((r) => setTimeout(r, 10));
  expect(done).not.toHaveBeenCalled();
  FakeEventSource.last.emit('snapshot', snapshot(3));
  await adding;
  expect(done).toHaveBeenCalledWith('Node-D');
});

it('turns rejections and network failures into ClusterError', async () => {
  const engine = await connect();
  fetchMock.mockResolvedValueOnce(reply({ detail: 'Node-C is the last healthy node' }, 409));
  await expect(engine.crashNode('Node-C')).rejects.toThrow(new ClusterError('Node-C is the last healthy node'));
  fetchMock.mockRejectedValueOnce(new TypeError('network'));
  await expect(engine.reset()).rejects.toBeInstanceOf(ClusterError);
});

it('sends only the first and latest values of a fast slider drag', async () => {
  const engine = await connect();
  fetchMock.mockImplementation(async () => reply({ revision: 1 }));
  await Promise.all([13, 14, 15, 16].map((count, i) => engine.setVnodesPerNode(count, { continuing: i > 0 })));
  expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init!.body as string))).toEqual([
    { count: 13, continuing: false },
    { count: 16, continuing: true },
  ]);
});

it('gives up when the service never answers', async () => {
  vi.useFakeTimers();
  const connecting = RemoteClusterEngine.connect('/api/cluster', { timeoutMs: 4000 });
  const failed = expect(connecting).rejects.toBeInstanceOf(ClusterError);
  vi.advanceTimersByTime(4000);
  await failed;
  expect(FakeEventSource.last.readyState).toBe(FakeEventSource.CLOSED);
});

it('reopens the stream after the browser gives up', async () => {
  const engine = await connect();
  vi.useFakeTimers();
  FakeEventSource.last.close();
  FakeEventSource.last.onerror!();
  expect(engine.telemetry.getSnapshot().connected).toBe(false);
  vi.advanceTimersByTime(1000);
  expect(FakeEventSource.opened).toBe(2);
  FakeEventSource.last.emit('snapshot', snapshot(0));
  expect(engine.telemetry.getSnapshot().connected).toBe(true);
});
