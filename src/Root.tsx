import { useEffect, useState } from 'react';
import { App } from './App';
import { LocalClusterEngine, RemoteClusterEngine } from './engine';

export type ExecutionMode = 'browser' | 'live';

export interface Execution {
  readonly mode: ExecutionMode;
  /** False on builds that can't reach a backend, such as GitHub Pages. */
  readonly liveAvailable: boolean;
  readonly connecting: boolean;
  readonly error: string | null;
  select(mode: ExecutionMode): void;
}

const LIVE_API = '/api/cluster';
const CONNECT_TIMEOUT_MS = 4000;

// The live cluster needs /api forwarded to the backend on the same origin. The dev server
// does that (vite.config.ts), and so does the site in backend/docker-compose.yml.
const LIVE_AVAILABLE = import.meta.env.DEV || import.meta.env.VITE_LIVE_CLUSTER === 'true';

/** Chooses between the in-browser engine and the live cluster. */
export function Root() {
  // Kept for the whole visit, so switching to live and back doesn't lose the browser cluster.
  const [local] = useState(() => new LocalClusterEngine());
  const [remote, setRemote] = useState<RemoteClusterEngine | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => remote?.dispose(), [remote]);

  const select = async (mode: ExecutionMode) => {
    setError(null);
    if (mode === 'browser') {
      setRemote(null);
      return;
    }
    if (remote || connecting || !LIVE_AVAILABLE) return;
    setConnecting(true);
    try {
      setRemote(await RemoteClusterEngine.connect(LIVE_API, { timeoutMs: CONNECT_TIMEOUT_MS }));
    } catch {
      setError(
        'Can’t reach the live cluster. Start it with: docker compose -f backend/docker-compose.yml up --build -d',
      );
    } finally {
      setConnecting(false);
    }
  };

  const execution: Execution = {
    mode: remote ? 'live' : 'browser',
    liveAvailable: LIVE_AVAILABLE,
    connecting,
    error,
    select: (mode) => void select(mode),
  };
  // A new key gives each engine fresh animations and trace state.
  return <App key={execution.mode} engine={remote ?? local} execution={execution} />;
}
