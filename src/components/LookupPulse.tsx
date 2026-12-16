import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'framer-motion';
import { useEffect } from 'react';
import { clockwiseDistance } from '../hashing';
import { PULSE_DURATION, type Pulse } from '../hooks/useTransientEffects';
import { CLIENT, MARKER_SIZE, RING_R, arcPath, lerp, polar, toAngle, type Point } from '../lib/geometry';
import { nodeColor } from '../lib/palette';

/** Progress at which the dot reaches the key's position, the virtual node, and the server. */
const RING_STOPS = [0.2, 0.72, 0.92] as const;
const MODULO_STOPS = [0.4, 0.4, 0.92] as const;

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** client -> key's hash position -> clockwise to the first vnode -> its physical server */
export function LookupPulse({ pulse, server }: { pulse: Pulse; server: Point }) {
  const reducedMotion = useReducedMotion();
  const progress = useMotionValue(reducedMotion ? 1 : 0);
  const isTrace = pulse.variant === 'trace';

  useEffect(() => {
    if (reducedMotion) return;
    const controls = animate(progress, 1, {
      duration: PULSE_DURATION[pulse.variant],
      delay: pulse.delay,
      ease: 'linear',
    });
    return () => controls.stop();
  }, [progress, pulse, reducedMotion]);

  const start = toAngle(pulse.hash);
  const sweep = pulse.targetHash === null ? 0 : toAngle(clockwiseDistance(pulse.hash, pulse.targetHash));
  const keyPoint = polar(RING_R, start);
  const vnodePoint = polar(RING_R, start + sweep);
  const [atKey, atVnode, atServer] = pulse.targetHash === null ? MODULO_STOPS : RING_STOPS;

  const positionAt = (t: number): Point => {
    if (t <= atKey) return lerp(CLIENT, keyPoint, ease(t / atKey));
    if (t < atVnode) return polar(RING_R, start + sweep * ease((t - atKey) / (atVnode - atKey)));
    return lerp(vnodePoint, server, ease(Math.min(1, (t - atVnode) / (atServer - atVnode))));
  };

  const x = useTransform(progress, (t) => positionAt(t).x);
  const y = useTransform(progress, (t) => positionAt(t).y);
  const dotOpacity = useTransform(progress, [0, 0.02, atServer, 1], [0, 1, 1, 0]);
  const requestLength = useTransform(progress, (t) => ease(Math.min(1, t / atKey)));
  const arcLength = useTransform(progress, (t) =>
    t <= atKey ? 0 : ease(Math.min(1, (t - atKey) / (atVnode - atKey))),
  );
  const hopOpacity = useTransform(progress, [atVnode, atServer], [0, 0.9]);
  const rippleRadius = useTransform(progress, [atServer, 1], [MARKER_SIZE, MARKER_SIZE + (isTrace ? 7 : 12)]);
  const rippleOpacity = useTransform(progress, [atServer - 0.01, atServer, 1], [0, 1, isTrace ? 1 : 0]);
  const color = nodeColor(pulse.ownerId);

  return (
    <motion.g exit={{ opacity: 0 }} transition={{ duration: 0.3 }} pointerEvents="none" data-testid="pulse">
      {isTrace && (
        <>
          <motion.path
            d={`M ${CLIENT.x} ${CLIENT.y} L ${keyPoint.x} ${keyPoint.y}`}
            style={{ pathLength: requestLength }}
            className="stroke-slate-400"
            strokeWidth={1.5}
            fill="none"
          />
          {sweep > 0 && (
            <motion.path
              d={arcPath(RING_R, start, sweep)}
              style={{ pathLength: arcLength }}
              className="stroke-white"
              strokeWidth={4}
              fill="none"
            />
          )}
          <motion.line
            x1={vnodePoint.x}
            y1={vnodePoint.y}
            x2={server.x}
            y2={server.y}
            style={{ opacity: hopOpacity }}
            stroke={color}
            strokeWidth={2}
            strokeDasharray="4 4"
          />
          <circle cx={keyPoint.x} cy={keyPoint.y} r={5} className="fill-slate-950 stroke-white" strokeWidth={2} />
        </>
      )}
      <motion.circle
        cx={server.x}
        cy={server.y}
        r={rippleRadius}
        style={{ opacity: rippleOpacity }}
        fill="none"
        stroke={color}
        strokeWidth={isTrace ? 3 : 1.5}
      />
      <motion.circle
        cx={x}
        cy={y}
        r={isTrace ? 7 : 4.5}
        style={{ opacity: dotOpacity }}
        fill={isTrace ? '#fff' : color}
        className="stroke-slate-950"
        strokeWidth={2}
      />
    </motion.g>
  );
}
