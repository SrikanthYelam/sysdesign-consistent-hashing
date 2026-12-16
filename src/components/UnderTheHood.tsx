import { useMemo, type ReactNode } from 'react';
import { hashKey, hashSpaceShare, lookupRing, moduloBucket, peakToFair, vnodeLabel, type SearchStep } from '../hashing';
import type { ClusterSnapshot } from '../engine';
import { hex, percent, plural } from '../lib/format';
import { Section } from './ui';

const LOWER_BOUND = `while (lo < hi) {
  mid = (lo + hi) >>> 1;
  if (ring[mid].hash < h) lo = mid + 1;
  else hi = mid;
}
return lo === ring.length ? 0 : lo;`;

const SYSTEMS = [
  ['Amazon Dynamo', 'The 2007 paper that popularised virtual nodes and replica preference lists.'],
  ['Apache Cassandra', 'A token ring with configurable vnodes per node (num_tokens).'],
  ['Riak KV', 'A ring split into a fixed number of equal partitions that nodes claim.'],
  ['Memcached clients', 'Ketama hashing runs in the client; the servers don’t know about each other.'],
  ['Envoy and HAProxy', 'Ring-hash load balancing keeps a client on the same upstream.'],
  ['Akamai', 'Consistent hashing was introduced in 1997 for web caching by its founders’ group.'],
] as const;

export function UnderTheHood({ snapshot, focusKey }: { snapshot: ClusterSnapshot; focusKey: string | null }) {
  const key = focusKey ?? snapshot.keys[0]?.key ?? 'user:4092';
  return (
    <Section title="Under the hood">
      {snapshot.mode === 'ring' ? <RingNotes snapshot={snapshot} exampleKey={key} /> : <ModuloNotes snapshot={snapshot} exampleKey={key} />}
      <Topic title="Who uses consistent hashing">
        <dl className="space-y-2">
          {SYSTEMS.map(([name, note]) => (
            <div key={name}>
              <dt className="font-medium text-slate-100">{name}</dt>
              <dd>{note}</dd>
            </div>
          ))}
        </dl>
        <p>
          Redis Cluster is a common mix-up: it maps keys to 16,384 fixed hash slots and assigns slots to nodes, without a ring.
        </p>
      </Topic>
    </Section>
  );
}

interface NotesProps {
  readonly snapshot: ClusterSnapshot;
  readonly exampleKey: string;
}

function RingNotes({ snapshot: { ring, keys, activeNodeIds, vnodesPerNode }, exampleKey }: NotesProps) {
  const hash = hashKey(exampleKey);
  const steps: SearchStep[] = [];
  const found = lookupRing(ring, hash, steps)!;
  const last = ring[ring.length - 1]!;
  const wrapping = keys.filter((k) => k.hash > last.hash).length;
  const peak = useMemo(() => peakToFair([...hashSpaceShare(ring).values()]), [ring]);

  return (
    <>
      <Topic title="Binary search: lower_bound" open>
        <p>
          The ring is a sorted array of {ring.length} vnode hashes. Finding an owner means finding the
          first hash at or above the key’s, which takes {plural(steps.length, 'comparison')} here instead of up to {ring.length}.
        </p>
        <Code>{LOWER_BOUND}</Code>
        <p>
          Searching for <Mono>{exampleKey}</Mono>, h = <Mono>{hex(hash)}</Mono>
        </p>
        <table className="w-full font-mono text-xs tabular-nums" data-testid="search-steps">
          <thead>
            <tr className="text-left text-slate-400">
              <th className="py-1 font-normal">lo</th>
              <th className="font-normal">hi</th>
              <th className="font-normal">mid</th>
              <th className="font-normal">ring[mid]</th>
              <th className="font-normal">go</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((s, i) => (
              <tr key={i} className="border-t border-slate-800 text-slate-200">
                <td className="py-1">{s.lo}</td>
                <td>{s.hi}</td>
                <td>{s.mid}</td>
                <td>{hex(s.midHash)}</td>
                <td>{s.goRight ? '< h, right' : '≥ h, left'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Result: index {found.index}, <Mono>{vnodeLabel(found.point.nodeId, found.point.vnodeIndex)}</Mono>.
        </p>
      </Topic>
      <Topic title="Wrap-around at 2³²">
        <p>
          The last vnode sits at <Mono>{hex(last.hash)}</Mono>. A key hashing above it finds nothing to its right, so the search
          returns <Mono>ring.length</Mono> and the lookup continues at index 0, like a clock passing 12.
        </p>
        <p>
          {plural(wrapping, 'cached key')} currently {wrapping === 1 ? 'wraps' : 'wrap'} to{' '}
          <Mono>{vnodeLabel(ring[0]!.nodeId, ring[0]!.vnodeIndex)}</Mono>.
          {found.wrapped && ` ${exampleKey} is one of them${keys.some((k) => k.key === exampleKey) ? '' : ', once inserted'}.`}
        </p>
      </Topic>
      <Topic title="Why virtual nodes prevent skew">
        <p>
          A few random points split a circle very unevenly. With many points per server, each server owns many small arcs and the
          differences average out.
        </p>
        <p>
          Now: {activeNodeIds.length} × {vnodesPerNode} = {plural(ring.length, 'vnode')}. The busiest server owns {peak.toFixed(2)}×
          its fair share of the ring.
        </p>
        <p>
          They also spread recovery. When a server fails, each of its arcs passes to whichever server is next, so the load is
          shared out instead of landing on a single neighbour. The cost is a larger ring to store and search.
        </p>
      </Topic>
    </>
  );
}

function ModuloNotes({ snapshot: { activeNodeIds }, exampleKey }: NotesProps) {
  const n = activeNodeIds.length;
  const hash = hashKey(exampleKey);
  const [now, next] = [moduloBucket(hash, n), moduloBucket(hash, n + 1)];
  return (
    <Topic title="Why modulo reshuffles everything" open>
      <p>The owner is the remainder of the hash divided by the number of active nodes. That is balanced and needs no ring.</p>
      <Code>{`h = ${hash}   // ${exampleKey}
h % ${n} = ${now}   // now
h % ${n + 1} = ${next}   // after adding a node`}</Code>
      <p>
        {now === next
          ? 'This key happens to keep its bucket number, but most don’t.'
          : 'This key would change bucket, and so would most others.'}{' '}
        Growing from {n} to {n + 1} nodes moves about {percent(n, n + 1, 0)} of all keys. On a ring it would be about{' '}
        {percent(1, n + 1, 0)}, all of them going to the new node.
      </p>
      <p>For a cache, every moved key is a miss, and all of those misses reach the database at once.</p>
    </Topic>
  );
}

function Topic({ title, open = false, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group border-t border-slate-800 first-of-type:border-t-0">
      <summary className="flex list-none items-center justify-between py-2.5 font-medium text-slate-200 hover:text-white">
        {title}
        <svg viewBox="0 0 12 12" className="size-3 text-slate-400 transition-transform group-open:rotate-90" aria-hidden>
          <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth={1.5} />
        </svg>
      </summary>
      <div className="space-y-2.5 pb-4 text-[13px] leading-relaxed text-slate-300">{children}</div>
    </details>
  );
}

const Mono = ({ children }: { children: ReactNode }) => <code className="font-mono text-xs break-all text-slate-100">{children}</code>;

const Code = ({ children }: { children: string }) => (
  <pre className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900 p-3 font-mono text-xs leading-relaxed text-slate-200">
    {children}
  </pre>
);
