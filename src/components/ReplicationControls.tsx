import type { ReplicationSettings } from '../engine';
import { Section } from './ui';

const MAX_REPLICAS = 3;

interface Props {
  readonly value: ReplicationSettings;
  readonly onChange: (next: ReplicationSettings) => void;
}

export function ReplicationControls({ value, onChange }: Props) {
  const { replicas, readQuorum, writeQuorum } = value;
  const overlaps = readQuorum + writeQuorum > replicas;
  return (
    <Section title="Replication" aside={`N=${replicas} R=${readQuorum} W=${writeQuorum}`}>
      <div className="grid grid-cols-3 gap-2">
        <Choice
          label="Copies (N)"
          value={replicas}
          max={MAX_REPLICAS}
          onChange={(n) =>
            onChange({ replicas: n, readQuorum: Math.min(readQuorum, n), writeQuorum: Math.min(writeQuorum, n) })
          }
        />
        <Choice label="Read (R)" value={readQuorum} max={replicas} onChange={(r) => onChange({ ...value, readQuorum: r })} />
        <Choice label="Write (W)" value={writeQuorum} max={replicas} onChange={(w) => onChange({ ...value, writeQuorum: w })} />
      </div>
      <p className="mt-2 text-xs text-slate-400">
        {replicas === 1
          ? 'One copy per key: a crash loses that node’s values.'
          : overlaps
            ? 'R + W > N: every read reaches at least one node with the latest write.'
            : 'R + W ≤ N: faster, but a read can miss the latest write.'}
      </p>
    </Section>
  );
}

function Choice(props: { label: string; value: number; max: number; onChange: (value: number) => void }) {
  return (
    <label className="text-xs text-slate-400">
      {props.label}
      <select
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
        className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-[13px] text-slate-100"
      >
        {Array.from({ length: props.max }, (_, i) => (
          <option key={i + 1}>{i + 1}</option>
        ))}
      </select>
    </label>
  );
}
