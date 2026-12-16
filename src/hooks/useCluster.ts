import { useCallback, useSyncExternalStore } from 'react';
import type { ClusterSnapshot, ICacheClusterEngine } from '../engine';

export function useCluster(engine: ICacheClusterEngine): ClusterSnapshot {
  const subscribe = useCallback((listener: () => void) => engine.subscribe(listener), [engine]);
  const getSnapshot = useCallback(() => engine.getSnapshot(), [engine]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
