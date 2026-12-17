import { useCallback, useMemo, useRef, useState } from 'react';
import { BATCH_SIZE, ControlPanel, type ControlActions } from './components/ControlPanel';
import { HashRingCanvas } from './components/HashRingCanvas';
import { InsightsPanel } from './components/InsightsPanel';
import { ConnectionNotice } from './components/LiveMetrics';
import type { Execution } from './Root';
import { TraceStrip, type Trace } from './components/TraceStrip';
import { ClusterError, generateKeys, type ICacheClusterEngine, type OperationResult } from './engine';
import { useCluster } from './hooks/useCluster';
import { useTransientEffects } from './hooks/useTransientEffects';

export function App({ engine, execution }: { engine: ICacheClusterEngine; execution: Execution }) {
  const snapshot = useCluster(engine);
  const { pulses, highlighting, playPulses, showHighlight } = useTransientEffects(snapshot);
  const [lastTrace, setLastTrace] = useState<Trace | null>(null);
  const focusKey = lastTrace?.result.key ?? null;
  const [error, setError] = useState<string | null>(null);
  const batchSeed = useRef(100);

  const run = useCallback(async (command: () => Promise<unknown>) => {
    try {
      await command();
      setError(null);
    } catch (e) {
      if (!(e instanceof ClusterError)) console.error(e);
      setError(e instanceof Error ? e.message : 'The cluster rejected that command.');
    }
  }, []);

  const trace = useCallback(
    (operation: () => Promise<OperationResult>) =>
      run(async () => {
        const result = await operation();
        const current = engine.getSnapshot();
        setLastTrace({ result, placementVersion: current.placementVersion });
        playPulses([result], current);
      }),
    [engine, playPulses, run],
  );

  const readKey = useCallback((key: string) => void trace(() => engine.get(key)), [engine, trace]);

  const actions = useMemo<ControlActions>(
    () => ({
      setMode: (mode) => void run(() => engine.setMode(mode)),
      setVnodes: (count, continuing) => run(() => engine.setVnodesPerNode(count, { continuing })),
      setReplication: (settings) => void run(async () => engine.setReplication?.(settings)),
      addNode: () => void run(() => engine.addNode()),
      crashNode: (id) => void run(() => engine.crashNode(id)),
      recoverNode: (id) => void run(() => engine.recoverNode(id)),
      removeNode: (id) => void run(() => engine.removeNode(id)),
      reset: () => {
        setLastTrace(null);
        void run(() => engine.reset());
      },
      insertKey: (key) => void trace(() => engine.put(key)),
      insertBatch: () =>
        void run(async () => {
          const existing = new Set(engine.getSnapshot().keys.map((k) => k.key));
          const results = await engine.putBatch(generateKeys(BATCH_SIZE, existing, batchSeed.current++));
          playPulses(results, engine.getSnapshot());
        }),
      readKey: (typed) => {
        const { keys } = engine.getSnapshot();
        const key = typed.trim() || keys[Math.floor(Math.random() * keys.length)]?.key;
        if (key) readKey(key);
      },
    }),
    [engine, playPulses, readKey, run, trace],
  );

  return (
    <div className="flex min-h-dvh flex-col xl:h-dvh">
      <header className="flex flex-wrap items-baseline gap-x-4 border-b border-slate-800 px-4 py-3">
        <h1 className="text-base font-semibold text-slate-50">Consistent Hashing Ring Simulator</h1>
        <p className="text-slate-400">See which cache node owns each key, and what moves when nodes change</p>
        {engine.telemetry && <ConnectionNotice telemetry={engine.telemetry} />}
      </header>
      <div className="grid flex-1 xl:min-h-0 xl:grid-cols-[310px_minmax(0,1fr)_370px]">
        <aside aria-label="Cluster controls" className="order-2 border-slate-800 max-xl:border-t xl:order-1 xl:overflow-y-auto xl:border-r">
          <ControlPanel snapshot={snapshot} actions={actions} error={error} execution={execution} />
        </aside>
        <main className="order-1 flex min-w-0 flex-col xl:order-2 xl:min-h-0">
          <HashRingCanvas
            snapshot={snapshot}
            pulses={pulses}
            highlighting={highlighting}
            focusKey={focusKey}
            onReadKey={readKey}
          />
          <TraceStrip snapshot={snapshot} trace={lastTrace} />
        </main>
        <aside aria-label="Load distribution and notes" className="order-3 border-slate-800 max-xl:border-t xl:overflow-y-auto xl:border-l">
          <InsightsPanel
            snapshot={snapshot}
            focusKey={focusKey}
            highlighting={highlighting}
            onShowMoved={showHighlight}
            telemetry={engine.telemetry}
          />
        </aside>
      </div>
    </div>
  );
}
