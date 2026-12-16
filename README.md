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

## Deploy to GitHub Pages

[`deploy-pages.yml`](.github/workflows/deploy-pages.yml) tests, builds and
publishes the site on every push to `main`. Enable it once under **Settings >
Pages > Build and deployment > Source: GitHub Actions**. The site is then served
at <https://srikanthyelam.github.io/sysdesign-consistent-hashing/>.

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

## How a key finds its server

Every key is hashed with MurmurHash3 (x86, 32-bit, seed 0) over its UTF-8 bytes,
giving a whole number from 0 to 2^32 − 1. The same key always gives the same
number: `user:4092` is `0x3E83AA31`, or 1,048,816,177.

**Consistent hashing (ring)**

1. Each server is hashed at several points, 12 by default: `Node-A#0`,
   `Node-A#1` and so on. These are its virtual nodes.
2. All virtual node hashes go into one sorted list.
3. A binary search finds the first one at or above the key's hash. If there is
   none, the lookup wraps around to the first in the list.
4. The server that owns that virtual node owns the key.

With the starting three nodes, the first virtual node at or above `user:4092` is
`Node-C#3`, so Node-C owns it.

**Modulo**

The server is `hash % N`, where N is the number of active servers. With the
starting three nodes, `1048816177 % 3` is 1, which is Node-B (counting from 0).

**What the degrees mean**

The app also shows each hash as an angle, such as 87.91° for `user:4092`. This is
the same number rescaled so it can be drawn on a circle:

```text
1,048,816,177 / 2^32 × 360 = 87.91°
```

The angle is for display only. Lookups compare the whole-number hashes. On the
ring, a larger hash is further clockwise, so the picture matches the lookup. In
modulo mode, the position has no bearing on which server owns the key.

The code is in [`hash.ts`](src/hashing/hash.ts), [`ring.ts`](src/hashing/ring.ts)
and [`modulo.ts`](src/hashing/modulo.ts).

## How it is organised

| Path | Responsibility |
| --- | --- |
| `src/hashing/` | Pure functions: MurmurHash3, ring construction, `lowerBound`, replicas, modulo, migration diffs |
| `src/engine/` | `ICacheClusterEngine` and the in-memory `LocalClusterEngine` |
| `src/hooks/` | Engine subscription, and the lifetime of pulses and highlights |
| `src/lib/` | Ring geometry, node colors, formatting |
| `src/components/` | The three panels and the SVG canvas |

`src/hashing/` and `src/engine/` don't import React or touch the DOM.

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
