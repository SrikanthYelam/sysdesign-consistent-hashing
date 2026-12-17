import { useSyncExternalStore } from 'react';
import type { LiveTelemetry } from '../engine';
import { percent } from '../lib/format';
import { Metric, Section } from './ui';

const ms = (value: number | null) => (value === null ? '–' : `${value.toFixed(1)} ms`);

/** Figures measured by the backend service. Only shown for a live cluster. */
export function LiveMetrics({ telemetry }: { telemetry: LiveTelemetry }) {
  const { sample } = useSyncExternalStore(telemetry.subscribe, telemetry.getSnapshot);
  if (!sample) return null;
  const reads = sample.hits + sample.misses;
  return (
    <Section title="Live traffic" aside="updates every second">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Metric label="Reads per second" value={sample.readsPerSecond} />
        <Metric label="Database reads per second" value={sample.databaseReadsPerSecond} />
        <Metric label="Hit rate since reset" value={reads === 0 ? '–' : percent(sample.hits, reads)} />
        <Metric label="p99 latency" value={ms(sample.p99Ms)} />
      </dl>
      <p className="mt-3 text-xs text-slate-400">
        {sample.lastDetectionMs === null
          ? 'Crash a node to measure how long health checks take to notice.'
          : `The last crash was noticed ${(sample.lastDetectionMs / 1000).toFixed(1)} s after the node’s last good health check.`}
      </p>
    </Section>
  );
}

export function ConnectionNotice({ telemetry }: { telemetry: LiveTelemetry }) {
  const { connected } = useSyncExternalStore(telemetry.subscribe, telemetry.getSnapshot);
  return (
    <p role="status" className={`ml-auto font-mono text-xs ${connected ? 'text-slate-400' : 'text-amber-300'}`}>
      {connected ? 'live cluster' : 'connection lost, retrying…'}
    </p>
  );
}
