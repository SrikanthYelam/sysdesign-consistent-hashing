import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { nodeColor, nodeLetter } from '../lib/palette';

const BUTTON = {
  primary: 'border-slate-100 bg-slate-100 text-slate-950 hover:bg-white',
  secondary: 'border-slate-700 bg-slate-900 text-slate-100 hover:border-slate-500 hover:bg-slate-800',
  quiet: 'border-transparent text-slate-300 hover:bg-slate-800 hover:text-white',
} as const;

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: keyof typeof BUTTON;
  readonly small?: boolean;
}

export function Button({ variant = 'secondary', small, className = '', ...props }: ButtonProps) {
  return (
    <button
      type="button"
      className={`rounded-md border font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${small ? 'px-2 py-1 text-xs' : 'px-3 py-2 text-sm'} ${BUTTON[variant]} ${className}`}
      {...props}
    />
  );
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-slate-800 p-4 last:border-b-0">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
        {aside && <div className="font-mono text-xs text-slate-400 tabular-nums">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

export function NodeBadge({ nodeId, down = false }: { nodeId: string; down?: boolean }) {
  const color = nodeColor(nodeId);
  return (
    <span
      aria-hidden
      className="grid size-5 shrink-0 place-items-center rounded-full border-2 font-mono text-[11px] font-bold"
      style={{ borderColor: color, background: down ? 'transparent' : color, color: down ? '#94a3b8' : '#020617' }}
    >
      {nodeLetter(nodeId)}
    </span>
  );
}

export function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="font-mono text-2xl text-slate-50 tabular-nums">{value}</dd>
    </div>
  );
}
