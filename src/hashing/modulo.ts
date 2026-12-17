/**
 * Naive placement: bucket = hash(key) % N.
 * Balanced, but changing N changes the remainder of almost every key:
 * growing N -> N+1 relocates about N/(N+1) of them.
 */
export function moduloBucket(hash: number, nodeCount: number): number {
  return nodeCount > 0 ? hash % nodeCount : -1;
}

export function lookupModulo(nodeIds: readonly string[], hash: number): string | null {
  return nodeIds[moduloBucket(hash, nodeIds.length)] ?? null;
}

/** Owner bucket plus the next ones in order, so replicas are distinct nodes. */
export function lookupModuloReplicas(nodeIds: readonly string[], hash: number, count: number): string[] {
  const first = moduloBucket(hash, nodeIds.length);
  return Array.from({ length: Math.min(count, nodeIds.length) }, (_, i) => nodeIds[(first + i) % nodeIds.length]!);
}
