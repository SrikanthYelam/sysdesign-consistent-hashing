import { motion } from 'framer-motion';
import { useMemo } from 'react';
import { hashSpaceShare, peakToFair } from '../hashing';
import type { ClusterSnapshot, RoutingMode } from '../engine';
import { percent } from '../lib/format';
import { nodeColor } from '../lib/palette';
import { UnderTheHood } from './UnderTheHood';
import { Button, NodeBadge, Section } from './ui';

interface Props {
  readonly snapshot: ClusterSnapshot;
  readonly focusKey: string | null;
  readonly highlighting: boolean;
  readonly onShowMoved: () => void;
}

export function InsightsPanel({ snapshot, focusKey, highlighting, onShowMoved }: Props) {
  return (
    <>
      <Distribution snapshot={snapshot} />
      <Rebalance snapshot={snapshot} highlighting={highlighting} onShowMoved={onShowMoved} />
      <UnderTheHood snapshot={snapshot} focusKey={focusKey} />
    </>
  );
}

function Distribution({ snapshot: { mode, nodes, keys, ring, activeNodeIds } }: { snapshot: ClusterSnapshot }) {
  const space = useMemo(() => hashSpaceShare(ring), [ring]);
  const counts = useMemo(() => {
    const result = new Map(nodes.map((n) => [n.id, 0]));
    for (const { ownerId } of keys) result.set(ownerId, (result.get(ownerId) ?? 0) + 1);
    return result;
  }, [nodes, keys]);
  const fair = keys.length / activeNodeIds.length;
  // The scale grows past twice the fair share only when a node needs it.
  const scale = Math.max(fair * 2, ...counts.values()) || 1;
  const peak = peakToFair(activeNodeIds.map((id) => counts.get(id) ?? 0));

  return (
    <Section title="Key distribution" aside={`busiest ${peak.toFixed(2)}× fair`}>
      <ul className="space-y-2.5">
        {nodes.map(({ id, status }) => {
          const count = counts.get(id) ?? 0;
          const isDown = status === 'down';
          const owned = mode === 'ring' ? (space.get(id) ?? 0) : 1 / activeNodeIds.length;
          return (
            <li key={id} data-testid="load-row">
              <div className="mb-1 flex items-center gap-2 font-mono text-[13px] tabular-nums">
                <NodeBadge nodeId={id} down={isDown} />
                <span className={`flex-1 ${isDown ? 'text-slate-400' : 'text-slate-100'}`}>
                  {id}{isDown && ' (crashed)'}
                </span>
                <span className="text-slate-100">{count} keys</span>
                <span className="w-13 text-right text-slate-300">{percent(count, keys.length)}</span>
              </div>
              <div
                className="relative h-2 rounded-r bg-slate-900"
                title={isDown ? `${id} is down` : `${id} owns ${percent(owned, 1)} of the ${mode === 'ring' ? 'ring' : 'buckets'}`}
              >
                <motion.div
                  className="h-full rounded-r"
                  style={{ background: nodeColor(id) }}
                  initial={false}
                  animate={{ width: `${(count / scale) * 100}%` }}
                  transition={{ duration: 0.4, ease: 'easeOut' }}
                />
                {!isDown && (
                  <div className="absolute -inset-y-0.5 w-0.5 bg-slate-200" style={{ left: `${(fair / scale) * 100}%` }} />
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 flex items-center gap-2 text-xs text-slate-400">
        <span className="h-3 w-0.5 bg-slate-200" />
        Fair share: {fair.toFixed(1)} keys per active node
      </p>
    </Section>
  );
}

const STRATEGY: Record<RoutingMode, string> = { ring: 'Consistent', modulo: 'Modulo' };

function Rebalance({ snapshot, highlighting, onShowMoved }: Omit<Props, 'focusKey'>) {
  const { mode, keys, lastChange, activeNodeIds } = snapshot;
  const diff = lastChange?.diff[mode];
  return (
    <Section title="Rebalance" aside={lastChange?.label ?? 'no changes yet'}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Metric label="Total keys" value={keys.length} />
        <Metric label="Active nodes" value={activeNodeIds.length} />
        <Metric label="Keys migrated, last change" value={diff ? diff.moved.length : '–'} />
        <Metric label="Migration %" value={diff ? percent(diff.moved.length, diff.total) : '–'} />
      </dl>
      {lastChange ? (
        <div className="mt-4">
          <p className="mb-2 text-xs text-slate-400">Same change, both strategies: share of keys that move</p>
          {(['ring', 'modulo'] as const).map((strategy) => {
            const { moved, total } = lastChange.diff[strategy];
            return (
              <div key={strategy} className="mb-1.5 grid grid-cols-[84px_1fr_92px] items-center gap-2 text-xs">
                <span className={strategy === mode ? 'font-medium text-slate-100' : 'text-slate-400'}>{STRATEGY[strategy]}</span>
                <div className="h-2 rounded-r bg-slate-900">
                  <motion.div
                    className={`h-full rounded-r ${strategy === mode ? 'bg-slate-100' : 'bg-slate-500'}`}
                    initial={false}
                    animate={{ width: percent(moved.length, total) }}
                    transition={{ duration: 0.4, ease: 'easeOut' }}
                  />
                </div>
                <span className="text-right font-mono text-slate-200 tabular-nums">
                  {moved.length}/{total} {percent(moved.length, total, 0)}
                </span>
              </div>
            );
          })}
          {lastChange.kind === 'crash' && (
            <p className="mt-2 text-xs text-slate-400">
              The crashed node’s values are gone. Its keys show as hollow dots until a read refills them.
            </p>
          )}
          <Button small className="mt-2" onClick={onShowMoved} disabled={highlighting}>
            {highlighting ? 'Showing moved keys' : 'Show moved keys again'}
          </Button>
        </div>
      ) : (
        <p className="mt-3 text-xs text-slate-400">Add, crash or remove a node to see how many keys have to move.</p>
      )}
    </Section>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="font-mono text-2xl text-slate-50 tabular-nums">{value}</dd>
    </div>
  );
}
