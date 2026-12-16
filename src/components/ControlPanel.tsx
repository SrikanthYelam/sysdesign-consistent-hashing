import { useRef, useState } from 'react';
import { MAX_KEYS, MAX_NODES, MAX_VNODES, MIN_VNODES, type ClusterSnapshot, type RoutingMode } from '../engine';
import { EvennessChart } from './EvennessChart';
import { Button, NodeBadge, Section } from './ui';

export const BATCH_SIZE = 25;

export interface ControlActions {
  setMode(mode: RoutingMode): void;
  setVnodes(count: number, continuing: boolean): void;
  addNode(): void;
  crashNode(nodeId: string): void;
  recoverNode(nodeId: string): void;
  removeNode(nodeId: string): void;
  reset(): void;
  insertKey(key: string): void;
  insertBatch(): void;
  /** Reads `key`, or a random cached key when it is blank. */
  readKey(key: string): void;
}

const MODES: readonly { mode: RoutingMode; name: string; formula: string }[] = [
  { mode: 'ring', name: 'Consistent', formula: 'ring lookup' },
  { mode: 'modulo', name: 'Modulo', formula: 'hash(key) % N' },
];

interface Props {
  readonly snapshot: ClusterSnapshot;
  readonly actions: ControlActions;
  readonly error: string | null;
}

export function ControlPanel({ snapshot, actions, error }: Props) {
  const { mode, vnodesPerNode, nodes, activeNodeIds, keys } = snapshot;
  const [draft, setDraft] = useState('');
  const dragging = useRef(false);
  const dragMoved = useRef(false);

  return (
    <>
      <Section title="Routing mode">
        <div role="radiogroup" aria-label="Routing mode" className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1">
          {MODES.map((option) => (
            <label
              key={option.mode}
              className="cursor-pointer rounded-md px-2 py-1.5 text-center text-slate-300 transition-colors hover:text-white has-checked:bg-slate-100 has-checked:text-slate-950 has-focus-visible:outline-2 has-focus-visible:outline-slate-100"
            >
              <input
                type="radio"
                name="mode"
                className="sr-only"
                checked={mode === option.mode}
                onChange={() => actions.setMode(option.mode)}
              />
              <span className="block font-medium">{option.name}</span>
              <span className="block font-mono text-[11px]">{option.formula}</span>
            </label>
          ))}
        </div>
      </Section>

      <Section title="Virtual nodes" aside={<span className="text-slate-100">{vnodesPerNode} per server</span>}>
        <input
          type="range"
          aria-label="Virtual nodes per server"
          className="w-full accent-slate-100 disabled:opacity-40"
          min={MIN_VNODES}
          max={MAX_VNODES}
          value={vnodesPerNode}
          disabled={mode === 'modulo'}
          onPointerDown={() => {
            dragging.current = true;
            dragMoved.current = false;
          }}
          onPointerUp={() => (dragging.current = false)}
          onPointerCancel={() => (dragging.current = false)}
          onChange={(e) => {
            // One drag counts as one change, measured from where it started.
            actions.setVnodes(e.target.valueAsNumber, dragging.current && dragMoved.current);
            dragMoved.current = true;
          }}
        />
        <div className="flex justify-between font-mono text-xs text-slate-400">
          <span>{MIN_VNODES}</span>
          <span>{MAX_VNODES}</span>
        </div>
        {mode === 'ring' ? (
          <EvennessChart nodeIds={activeNodeIds} vnodes={vnodesPerNode} />
        ) : (
          <p className="mt-2 text-xs text-slate-400">Modulo hashing has no ring, so virtual nodes don’t apply.</p>
        )}
      </Section>

      <Section title="Cache nodes" aside={`${activeNodeIds.length} of ${nodes.length} up`}>
        <ul className="mb-3 space-y-1">
          {nodes.map((node) => {
            const isDown = node.status === 'down';
            const isLast = !isDown && activeNodeIds.length === 1;
            return (
              <li key={node.id} className="flex items-center gap-2">
                <NodeBadge nodeId={node.id} down={isDown} />
                <span className={`flex-1 font-mono text-[13px] ${isDown ? 'text-slate-400 line-through' : 'text-slate-100'}`}>
                  {node.id}
                </span>
                {isDown ? (
                  <Button small variant="quiet" onClick={() => actions.recoverNode(node.id)} aria-label={`Recover ${node.id}`}>
                    Recover
                  </Button>
                ) : (
                  <Button
                    small
                    variant="quiet"
                    disabled={isLast}
                    title={isLast ? 'The last active node must stay up' : 'Simulate an unplanned crash: its values are lost'}
                    onClick={() => actions.crashNode(node.id)}
                    aria-label={`Crash ${node.id}`}
                  >
                    Crash
                  </Button>
                )}
                <Button
                  small
                  variant="quiet"
                  disabled={isLast}
                  title={isLast ? 'The last active node must stay up' : 'Planned removal: keys are handed over'}
                  onClick={() => actions.removeNode(node.id)}
                  aria-label={`Remove ${node.id}`}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={actions.addNode} disabled={nodes.length >= MAX_NODES}>Add Cache Node</Button>
          <Button onClick={actions.reset}>Reset Cluster</Button>
        </div>
        {nodes.length >= MAX_NODES && (
          <p className="mt-2 text-xs text-slate-400">The simulator supports up to {MAX_NODES} nodes.</p>
        )}
      </Section>

      <Section title="Keys" aside={`${keys.length} / ${MAX_KEYS}`}>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            actions.insertKey(draft);
          }}
        >
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="user:4092"
            aria-label="Cache key"
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-[13px] text-slate-100 placeholder:text-slate-500"
          />
          <Button type="submit" variant="primary" disabled={!draft.trim()}>Insert Key</Button>
        </form>
        <div className="mt-2 grid gap-2">
          <Button onClick={() => actions.readKey(draft)}>Simulate Read Lookup</Button>
          <Button onClick={actions.insertBatch} disabled={keys.length + BATCH_SIZE > MAX_KEYS}>
            Insert Batch ({BATCH_SIZE} Keys)
          </Button>
        </div>
        <p className="mt-2 text-xs text-slate-400">
          Reads the key typed above, or a random one if it’s empty. You can also click any key on the ring.
        </p>
        <p role="alert" className="mt-2 text-xs text-amber-300 empty:hidden">{error}</p>
      </Section>
    </>
  );
}
