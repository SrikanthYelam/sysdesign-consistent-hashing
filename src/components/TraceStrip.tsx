import type { ReactNode } from 'react';
import { clockwiseDistance, lookupModulo, lookupRing, vnodeLabel } from '../hashing';
import type { ClusterSnapshot, OperationOutcome, OperationResult } from '../engine';
import { degrees, hex } from '../lib/format';
import { NodeBadge } from './ui';

const OUTCOME: Record<OperationOutcome, string> = {
  stored: 'stored',
  updated: 'already cached, updated',
  hit: 'hit',
  'miss-refilled': 'miss: value lost in crash, refilled from origin',
  unreachable: 'too few replicas answered, read from the database',
  absent: 'miss: never cached',
};

export interface Trace {
  readonly result: OperationResult;
  /** Placement the operation ran against; its outcome is only shown while that holds. */
  readonly placementVersion: number;
}

/** Routing of the last key in text. Recomputed from the live ring, so it can't go stale. */
export function TraceStrip({ snapshot, trace }: { snapshot: ClusterSnapshot; trace: Trace | null }) {
  if (!trace) {
    return (
      <p className="border-t border-slate-800 px-4 py-4 text-slate-400 sm:min-h-25">
        Insert or read a key to trace its route. Click any key on the ring to read it.
      </p>
    );
  }
  const { mode, ring, activeNodeIds } = snapshot;
  const { key, hash, op, outcome, latencyMs, replicas, ackedBy, quorumMet } = trace.result;
  const isCurrent = trace.placementVersion === snapshot.placementVersion;
  const found = mode === 'ring' ? lookupRing(ring, hash) : null;
  const ownerId = found?.point.nodeId ?? lookupModulo(activeNodeIds, hash);

  return (
    <div className="border-t border-slate-800 px-4 py-3 font-mono text-xs sm:min-h-25" data-testid="trace">
      <p className="mb-2 truncate text-[13px] text-slate-100" aria-live="polite">
        {isCurrent ? op : 'Route for'} {key}{' '}
        <span className="text-slate-400">({isCurrent ? OUTCOME[outcome] : 'after the cluster changed'})</span>
        {isCurrent && latencyMs !== undefined && <span className="text-slate-400"> {latencyMs.toFixed(1)} ms</span>}
      </p>
      <ol className="grid gap-x-4 gap-y-2 sm:grid-cols-3">
        <Step label="Hash">{hex(hash)}<Sub>{degrees(hash)} on the ring</Sub></Step>
        {found ? (
          <Step label="First vnode clockwise">
            {vnodeLabel(found.point.nodeId, found.point.vnodeIndex)}
            <Sub>
              {found.wrapped ? 'wrapped past 2³² − 1, ' : ''}+{degrees(clockwiseDistance(hash, found.point.hash))}
            </Sub>
          </Step>
        ) : (
          <Step label="Bucket">
            {hash % activeNodeIds.length}
            <Sub>hash % {activeNodeIds.length}</Sub>
          </Step>
        )}
        <Step label="Owner">
          {ownerId && (
            <span className="flex items-center gap-2">
              <NodeBadge nodeId={ownerId} />
              {ownerId}
            </span>
          )}
          {isCurrent && replicas && ackedBy && (
            <Sub>
              {ackedBy.length} of {replicas.length} answered, quorum {quorumMet ? 'met' : 'not met'}
            </Sub>
          )}
        </Step>
      </ol>
    </div>
  );
}

function Step({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li>
      <span className="block text-slate-400">{label}</span>
      <span className="text-[13px] text-slate-100 tabular-nums">{children}</span>
    </li>
  );
}

const Sub = ({ children }: { children: ReactNode }) => <span className="block text-xs text-slate-400">{children}</span>;
