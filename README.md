# Consistent Hashing Ring Simulator

An interactive page that shows how a distributed cache decides which server owns
each key, and how many keys have to move when servers come and go. Switch between
a consistent hashing ring and plain `hash(key) % N` to compare the two.

Built with React, TypeScript, Tailwind CSS and Framer Motion. Everything runs in
the browser; there is no backend.

## Run with Docker

```sh
docker build -t consistent-hashing-simulator .
docker run -d --name consistent-hashing -p 8090:80 consistent-hashing-simulator
```

Open <http://localhost:8090>. If port 8090 is taken, change only the first
number, for example `-p 9000:80`.

```sh
docker logs consistent-hashing     # nginx access log
docker rm -f consistent-hashing    # stop and remove
```

The first build stage runs the tests, type-checks and builds with Node. The
second contains only nginx and the static files. `GET /healthz` returns `ok` and
backs the container's health check.

## Run locally

Needs a current Node.js release (developed on Node 26).

```sh
npm install
npm run dev      # http://localhost:5180
npm test
npm run build    # type-check, then bundle to dist/
```

On Windows, if the tests fail with `Cannot read properties of undefined (reading
'config')`, the terminal's path starts with a lowercase drive letter. Run
`cd C:\path\to\repo` with a capital `C` and try again.

## Things to try

1. **Compare strategies.** Click *Add Cache Node*, then switch the routing mode.
   The same change is scored under both: going from 3 to 4 nodes should move
   about 25% of keys on a ring and about 75% with modulo.
2. **Create skew.** Drag virtual nodes down to 1, then up to 64, and watch the
   busiest node's share approach the fair share.
3. **Crash a node.** Its keys move to the next nodes clockwise, but the values
   are gone, so they turn hollow. Reading one is a miss that refills it.
4. **Follow a lookup.** Insert `user:4092` and watch it travel from the client to
   its hash, clockwise to the first virtual node, then to that server.

The cluster is limited to 8 nodes (one distinguishable color each) and 500 keys.
*Reset Cluster* restores 3 nodes, 12 virtual nodes and 40 keys, and keeps the
routing mode.

## How it is organised

| Path | Responsibility |
| --- | --- |
| `src/hashing/` | Pure functions: MurmurHash3, ring construction, `lowerBound`, replicas, modulo, migration diffs |
| `src/engine/` | `ICacheClusterEngine` and the in-memory `LocalClusterEngine` |
| `src/hooks/` | Engine subscription, and the lifetime of pulses and highlights |
| `src/lib/` | Ring geometry, node colors, formatting |
| `src/components/` | The three panels and the SVG canvas |

`src/hashing/` and `src/engine/` don't import React or touch the DOM.

Keys and virtual nodes (`Node-A#0`, `Node-A#1`, …) are hashed to 32 bits with
MurmurHash3 x86, seed 0, over UTF-8 bytes. The owner is the first virtual node
whose hash is at or above the key's, wrapping to index 0 past the end.

## Connecting a backend

The UI depends only on `ICacheClusterEngine`. `getSnapshot()` and `subscribe()`
are synchronous; every command returns a promise. A remote engine keeps the
latest snapshot and notifies listeners when the server publishes a new one:

```ts
export class RemoteClusterEngine implements ICacheClusterEngine {
  // e.g. commands over HTTP to ASP.NET Core, snapshots pushed over SignalR
}
```

Then change one line in `src/main.tsx`:

```ts
const engine: ICacheClusterEngine = new RemoteClusterEngine('/api/cluster');
```

Animations are triggered by snapshot changes, so a change pushed by the server is
highlighted just like a click.

| Extension | Status |
| --- | --- |
| Replication: `getReplicas(key, n)`, distinct nodes clockwise | Implemented and tested, not shown in the UI |
| Health checks: `checkHealth()` | Interface only |
| Quorum: `quorumRead()`, `quorumWrite()` | Interface only |

A backend that also computes placement must use the same hash, seed and virtual
node labels. The reference vectors in `src/hashing/hashing.test.ts` can be used to
check another implementation.
