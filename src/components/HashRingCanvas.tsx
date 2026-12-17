import { AnimatePresence, motion } from 'framer-motion';
import { memo, useMemo, useState, type ReactNode } from 'react';
import { hashKey, lookupRing, vnodeLabel, type RebalanceDiff, type RingPoint } from '../hashing';
import type { CachedKey, ClusterSnapshot, NodeStatus } from '../engine';
import type { Pulse } from '../hooks/useTransientEffects';
import { degrees, hex, percent, plural } from '../lib/format';
import {
  CENTER, MARKER_SIZE, RING_R, VIEW, layoutKeys, layoutMarkers, ownedArcs, polar, toAngle, type Point,
} from '../lib/geometry';
import { nodeColor, nodeLetter } from '../lib/palette';
import { LookupPulse } from './LookupPulse';

type Hover =
  | { readonly type: 'key'; readonly key: string; readonly at: Point }
  | { readonly type: 'vnode'; readonly point: RingPoint; readonly at: Point }
  | { readonly type: 'node'; readonly nodeId: string; readonly at: Point };
type SetHover = (hover: Hover | null) => void;

const STATUS: Record<NodeStatus, string> = { up: 'up', suspect: 'not responding', down: 'crashed' };

const firstVnodeHash = (nodeId: string) => hashKey(vnodeLabel(nodeId, 0));
const vnodeName = (point: RingPoint | undefined) => (point ? vnodeLabel(point.nodeId, point.vnodeIndex) : 'none');

interface Props {
  readonly snapshot: ClusterSnapshot;
  readonly pulses: readonly Pulse[];
  readonly highlighting: boolean;
  readonly focusKey: string | null;
  readonly onReadKey: (key: string) => void;
}

export function HashRingCanvas({ snapshot, pulses, highlighting, focusKey, onReadKey }: Props) {
  const { mode, nodes, ring, keys, lastChange } = snapshot;
  const [hover, setHover] = useState<Hover | null>(null);
  const markers = useMemo(() => layoutMarkers({ mode, nodes }, firstVnodeHash), [mode, nodes]);
  const diff = highlighting && lastChange ? lastChange.diff[mode] : null;
  const moved = useMemo(() => (diff ? new Set(diff.moved.map((m) => m.key)) : null), [diff]);
  const wrapActive = pulses.some((p) => p.variant === 'trace' && p.targetHash !== null && p.targetHash < p.hash);

  return (
    <div className="ring-stage grid h-[min(100vw,680px)] place-items-center xl:h-auto xl:min-h-0 xl:flex-1">
      <div className="ring-square relative">
        <svg
          viewBox={`0 0 ${VIEW} ${VIEW}`}
          className="size-full select-none font-mono"
          role="group"
          aria-label={`Hash space from 0 to 2^32 minus 1 with ${plural(nodes.length, 'node')} and ${plural(keys.length, 'key')}`}
        >
          <Scale wrapActive={wrapActive} />
          {mode === 'ring' ? (
            <RingBand ring={ring} setHover={setHover} />
          ) : (
            <circle cx={CENTER} cy={CENTER} r={RING_R} fill="none" className="stroke-slate-800" strokeWidth={10} />
          )}
          <KeyDots keys={keys} moved={moved} focusKey={focusKey} setHover={setHover} onReadKey={onReadKey} />

          {nodes.map((node) => {
            const { position, anchor } = markers.get(node.id)!;
            const color = nodeColor(node.id);
            const isDown = node.status === 'down';
            const owned = keys.filter((k) => k.ownerId === node.id).length;
            const show = () => setHover({ type: 'node', nodeId: node.id, at: position });
            const hide = () => setHover(null);
            return (
              <motion.g
                key={`${mode}-${node.id}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                tabIndex={0}
                role="img"
                aria-label={`${node.id}, ${node.status === 'up' ? '' : `${STATUS[node.status]}, `}${plural(owned, 'key')}`}
                onPointerEnter={show}
                onPointerLeave={hide}
                onFocus={show}
                onBlur={hide}
                data-testid="node"
              >
                {node.status === 'suspect' && (
                  <circle
                    cx={position.x} cy={position.y} r={MARKER_SIZE + 5}
                    fill="none" className="stroke-amber-300" strokeWidth={2} strokeDasharray="4 4"
                  />
                )}
                {anchor && (
                  <line
                    x1={anchor.x} y1={anchor.y} x2={position.x} y2={position.y}
                    stroke={color} strokeWidth={1.5} strokeDasharray={isDown ? '3 3' : undefined}
                  />
                )}
                <circle
                  cx={position.x} cy={position.y} r={MARKER_SIZE}
                  fill={isDown ? '#020617' : color} stroke={color} strokeWidth={2}
                  strokeDasharray={isDown ? '4 3' : undefined}
                />
                <text
                  x={position.x} y={position.y} textAnchor="middle" dominantBaseline="central"
                  className={`text-[16px] font-bold ${isDown ? 'fill-slate-400' : 'fill-slate-950'}`}
                >
                  {nodeLetter(node.id)}
                </text>
                {isDown && (
                  <path
                    d={`M ${position.x - 11} ${position.y - 11} l 22 22`}
                    className="stroke-slate-300" strokeWidth={2}
                  />
                )}
              </motion.g>
            );
          })}

          <AnimatePresence>
            {pulses.map((pulse) => {
              const server = markers.get(pulse.ownerId);
              return server && <LookupPulse key={pulse.id} pulse={pulse} server={server.position} />;
            })}
          </AnimatePresence>
          <CenterReadout diff={diff} keyCount={keys.length} />
        </svg>
        {hover && <Tooltip hover={hover} snapshot={snapshot} />}
      </div>
    </div>
  );
}

function Scale({ wrapActive }: { wrapActive: boolean }) {
  const labels = [
    { angle: 90, text: '2^30', sub: '90°' },
    { angle: 180, text: '2^31', sub: '180°' },
    { angle: 270, text: '3·2^30', sub: '270°' },
  ];
  const [inner, outer] = [polar(RING_R - 12, 0), polar(RING_R + 82, 0)];
  return (
    <g>
      {labels.map(({ angle, text, sub }) => {
        const at = polar(350, angle);
        return (
          <text key={angle} x={at.x} y={at.y} textAnchor="middle" className="fill-slate-400 text-[13px]">
            {text}
            <tspan x={at.x} dy={15} className="text-[12px]">{sub}</tspan>
          </text>
        );
      })}
      <line
        x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y}
        className={wrapActive ? 'stroke-white' : 'stroke-slate-500'}
        strokeWidth={wrapActive ? 3 : 1.5}
      />
      <text
        x={CENTER} y={34} textAnchor="middle"
        className={`text-[15px] font-semibold ${wrapActive ? 'fill-white' : 'fill-slate-300'}`}
      >
        0 / 2^32 wrap ↻
      </text>
    </g>
  );
}

/** Coloured ownership arcs plus one tick per virtual node. */
const RingBand = memo(function RingBand({ ring, setHover }: { ring: ClusterSnapshot['ring']; setHover: SetHover }) {
  return (
    <g>
      {ownedArcs(ring).map((arc, i) => (
        <path key={i} d={arc.path} stroke={nodeColor(arc.nodeId)} strokeWidth={10} fill="none" />
      ))}
      {ring.map((point) => {
        const angle = toAngle(point.hash);
        const [a, b] = [polar(RING_R - 5, angle), polar(RING_R + 18, angle)];
        return (
          <g
            key={vnodeName(point)}
            onPointerEnter={() => setHover({ type: 'vnode', point, at: b })}
            onPointerLeave={() => setHover(null)}
            data-testid="vnode"
          >
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={nodeColor(point.nodeId)} strokeWidth={2.5} />
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={9} />
          </g>
        );
      })}
    </g>
  );
});

interface KeyDotsProps {
  readonly keys: readonly CachedKey[];
  /** While a migration is highlighted: the keys that moved. Otherwise null. */
  readonly moved: ReadonlySet<string> | null;
  readonly focusKey: string | null;
  readonly setHover: SetHover;
  readonly onReadKey: (key: string) => void;
}

const KeyDots = memo(function KeyDots({ keys, moved, focusKey, setHover, onReadKey }: KeyDotsProps) {
  const positions = useMemo(() => layoutKeys(keys), [keys]);
  return (
    <g>
      {keys.map(({ key, ownerId, cold }) => {
        const at = positions.get(key)!;
        const color = nodeColor(ownerId);
        const hasMoved = moved?.has(key) ?? false;
        return (
          <g
            key={key}
            opacity={moved && !hasMoved ? 0.18 : 1}
            className="cursor-pointer transition-opacity duration-300"
            onPointerEnter={() => setHover({ type: 'key', key, at })}
            onPointerLeave={() => setHover(null)}
            onClick={() => onReadKey(key)}
            data-testid="key"
            data-moved={hasMoved || undefined}
          >
            <circle cx={at.x} cy={at.y} r={8} fill="transparent" />
            {hasMoved && (
              <motion.circle
                cx={at.x} cy={at.y} fill="none" className="stroke-white" strokeWidth={1.5}
                initial={{ r: 14, opacity: 0 }}
                animate={{ r: 7.5, opacity: 1 }}
                transition={{ duration: 0.5 }}
              />
            )}
            {focusKey === key && !moved && (
              <circle cx={at.x} cy={at.y} r={8} fill="none" className="stroke-white" strokeWidth={1.5} />
            )}
            <circle
              cx={at.x} cy={at.y} r={cold ? 3.4 : 4.4}
              fill={cold ? '#020617' : color} stroke={color} strokeWidth={cold ? 2 : 0}
            />
          </g>
        );
      })}
    </g>
  );
});

function CenterReadout({ diff, keyCount }: { diff: RebalanceDiff | null; keyCount: number }) {
  const fade = { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.2 } };
  return (
    <g textAnchor="middle" pointerEvents="none">
      <rect x={CENTER - 34} y={CENTER - 15} width={68} height={30} rx={6} className="fill-slate-900 stroke-slate-500" />
      <text x={CENTER} y={CENTER} dominantBaseline="central" className="fill-slate-100 text-[13px] font-medium">
        client
      </text>
      <AnimatePresence mode="wait">
        {diff ? (
          <motion.g key="diff" {...fade} data-testid="migration">
            <text x={CENTER} y={CENTER - 50} className="fill-white text-[34px] font-semibold">
              {diff.moved.length}
              <tspan className="fill-slate-300 text-[15px] font-normal" dx={8}>migrated</tspan>
            </text>
            <text x={CENTER} y={CENTER + 66} className="fill-slate-300 text-[34px] font-semibold">
              {diff.stayed}
              <tspan className="fill-slate-400 text-[15px] font-normal" dx={8}>stayed put</tspan>
            </text>
          </motion.g>
        ) : (
          <motion.text key="count" x={CENTER} y={CENTER + 38} className="fill-slate-400 text-[13px]" {...fade}>
            {plural(keyCount, 'key')} cached
          </motion.text>
        )}
      </AnimatePresence>
    </g>
  );
}

type Row = readonly [label: string, value: ReactNode];

function describe(hover: Hover, snapshot: ClusterSnapshot): { title: string; color: string; rows: Row[] } | null {
  const { mode, keys, ring, activeNodeIds, vnodesPerNode, nodes } = snapshot;
  if (hover.type === 'key') {
    const cached = keys.find((k) => k.key === hover.key);
    if (!cached) return null;
    return {
      title: cached.key,
      color: nodeColor(cached.ownerId),
      rows: [
        ['hash', hex(cached.hash)],
        ['position', degrees(cached.hash)],
        mode === 'ring'
          ? ['vnode', vnodeName(lookupRing(ring, cached.hash)?.point)]
          : [`hash % ${activeNodeIds.length}`, cached.hash % activeNodeIds.length],
        ['owner', cached.ownerId],
        ['value', cached.cold ? 'lost in crash' : 'cached'],
      ],
    };
  }
  if (hover.type === 'vnode') {
    const { point } = hover;
    if (!ring.includes(point)) return null;
    return {
      title: vnodeName(point),
      color: nodeColor(point.nodeId),
      rows: [
        ['hash', hex(point.hash)],
        ['decimal', point.hash.toLocaleString('en-US')],
        ['position', degrees(point.hash)],
        ['keys', keys.filter((k) => lookupRing(ring, k.hash)?.point === point).length],
      ],
    };
  }
  const node = nodes.find((n) => n.id === hover.nodeId);
  if (!node) return null;
  const isUp = node.status !== 'down';
  const owned = keys.filter((k) => k.ownerId === node.id).length;
  const placement: Row[] =
    mode === 'ring'
      ? [
          ['vnode #0', hex(firstVnodeHash(node.id))],
          ['position', degrees(firstVnodeHash(node.id))],
          ['vnodes', isUp ? vnodesPerNode : 0],
        ]
      : [['bucket', isUp ? activeNodeIds.indexOf(node.id) : 'none']];
  return {
    title: node.id,
    color: nodeColor(node.id),
    rows: [['status', STATUS[node.status]], ...placement, ['keys', `${owned} (${percent(owned, keys.length)})`]],
  };
}

function Tooltip({ hover, snapshot }: { hover: Hover; snapshot: ClusterSnapshot }) {
  const content = describe(hover, snapshot);
  if (!content) return null;
  // Opens toward the centre so it never leaves the canvas.
  const { x, y } = hover.at;
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 w-max rounded-md border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs shadow-xl shadow-black/50"
      style={{
        left: `${(x / VIEW) * 100}%`,
        top: `${(y / VIEW) * 100}%`,
        translate: `${x > CENTER ? 'calc(-100% - 16px)' : '16px'} ${y > CENTER ? 'calc(-100% - 8px)' : '8px'}`,
      }}
    >
      <p className="mb-1 flex items-center gap-2 font-semibold text-slate-100">
        <span className="size-2.5 rounded-full" style={{ background: content.color }} />
        {content.title}
      </p>
      <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
        {content.rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-slate-400">{label}</dt>
            <dd className="text-right text-slate-200 tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
