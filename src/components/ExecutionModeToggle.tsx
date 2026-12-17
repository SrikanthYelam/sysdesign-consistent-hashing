import type { Execution, ExecutionMode } from '../Root';
import { Section } from './ui';

const OPTIONS: readonly { mode: ExecutionMode; name: string; hint: string }[] = [
  { mode: 'browser', name: 'In browser', hint: 'simulated' },
  { mode: 'live', name: 'Live cluster', hint: '.NET + Redis' },
];

export function ExecutionModeToggle({ execution }: { execution: Execution }) {
  const { mode, liveAvailable, connecting, error, select } = execution;
  return (
    <Section title="Execution mode">
      <div role="radiogroup" aria-label="Execution mode" className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1">
        {OPTIONS.map((option) => {
          const unavailable = option.mode === 'live' && !liveAvailable;
          const hint =
            option.mode === 'live' && connecting ? 'connecting…' : unavailable ? 'run locally' : option.hint;
          return (
            <label
              key={option.mode}
              title={unavailable ? 'Clone the repository and run the backend locally to use the live cluster' : undefined}
              className="cursor-pointer rounded-md px-2 py-1.5 text-center text-slate-300 transition-colors hover:text-white has-checked:bg-slate-100 has-checked:text-slate-950 has-disabled:cursor-not-allowed has-disabled:opacity-50 has-disabled:hover:text-slate-300 has-focus-visible:outline-2 has-focus-visible:outline-slate-100"
            >
              <input
                type="radio"
                name="execution"
                className="sr-only"
                checked={mode === option.mode}
                disabled={unavailable}
                onChange={() => select(option.mode)}
              />
              <span className="block font-medium">{option.name}</span>
              <span className="block font-mono text-[11px]">{hint}</span>
            </label>
          );
        })}
      </div>
      <p role="alert" className="mt-2 text-xs text-amber-300 empty:hidden">{error}</p>
    </Section>
  );
}
