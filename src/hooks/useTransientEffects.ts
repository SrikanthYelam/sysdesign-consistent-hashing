import { useCallback, useEffect, useRef, useState } from 'react';
import { lookupRing } from '../hashing';
import type { ClusterSnapshot, OperationResult } from '../engine';

export interface Pulse {
  readonly id: number;
  readonly hash: number;
  readonly ownerId: string;
  /** Hash of the virtual node that answers the lookup; null in modulo mode. */
  readonly targetHash: number | null;
  /** 'trace' draws the whole path; 'light' is a lone dot, used for batches. */
  readonly variant: 'trace' | 'light';
  readonly delay: number;
}

/** Seconds. */
export const PULSE_DURATION = { trace: 2.6, light: 1.3 } as const;
const PULSE_LINGER = { trace: 1.2, light: 0.1 } as const;
const BATCH_STAGGER = 0.06;
const HIGHLIGHT_MS = 5000;

/**
 * Owns everything on the canvas that must disappear by itself.
 *
 * Each effect is removed by a timer instead of an animation callback, so it
 * goes away even if the browser pauses animation frames in a hidden tab. Any
 * placement change drops all pulses, whose paths would now be wrong.
 */
export function useTransientEffects({ placementVersion, lastChange }: ClusterSnapshot) {
  const [pulses, setPulses] = useState<readonly Pulse[]>([]);
  const [highlighting, setHighlighting] = useState(false);
  const pulseTimers = useRef(new Set<number>());
  const highlightTimer = useRef<number | undefined>(undefined);
  const nextId = useRef(0);

  const clearPulses = useCallback(() => {
    pulseTimers.current.forEach((timer) => window.clearTimeout(timer));
    pulseTimers.current.clear();
    setPulses([]);
  }, []);

  const clearHighlight = useCallback(() => {
    window.clearTimeout(highlightTimer.current);
    setHighlighting(false);
  }, []);

  const showHighlight = useCallback(() => {
    clearPulses();
    window.clearTimeout(highlightTimer.current);
    setHighlighting(true);
    highlightTimer.current = window.setTimeout(() => setHighlighting(false), HIGHLIGHT_MS);
  }, [clearPulses]);

  /** Replaces whatever is playing with pulses for these operations. */
  const playPulses = useCallback(
    (results: readonly OperationResult[], { mode, ring }: ClusterSnapshot) => {
      clearPulses();
      clearHighlight();
      const variant = results.length === 1 ? 'trace' : 'light';
      const created = results.map((r, i): Pulse => ({
        id: nextId.current++,
        hash: r.hash,
        ownerId: r.ownerId,
        targetHash: mode === 'ring' ? (lookupRing(ring, r.hash)?.point.hash ?? null) : null,
        variant,
        delay: i * BATCH_STAGGER,
      }));
      setPulses(created);
      for (const pulse of created) {
        const lifetime = pulse.delay + PULSE_DURATION[variant] + PULSE_LINGER[variant];
        const timer = window.setTimeout(() => {
          pulseTimers.current.delete(timer);
          setPulses((current) => current.filter((p) => p.id !== pulse.id));
        }, lifetime * 1000);
        pulseTimers.current.add(timer);
      }
    },
    [clearHighlight, clearPulses],
  );

  // Driven by the snapshot rather than by click handlers, so changes pushed by
  // a future backend are animated and cleaned up in the same way.
  const seenVersion = useRef(placementVersion);
  useEffect(() => {
    if (seenVersion.current === placementVersion) return;
    seenVersion.current = placementVersion;
    if (lastChange) {
      showHighlight();
    } else {
      clearPulses();
      clearHighlight();
    }
  }, [placementVersion, lastChange, showHighlight, clearPulses, clearHighlight]);

  useEffect(
    () => () => {
      clearPulses();
      clearHighlight();
    },
    [clearPulses, clearHighlight],
  );

  return { pulses, highlighting, playPulses, showHighlight };
}
