# Consistent Hashing Ring Simulator

An interactive page that shows how a distributed cache decides which server owns
each key, and how many keys have to move when servers come and go. Switch between
a consistent hashing ring and plain `hash(key) % N` to compare the two.

**[Open the simulator](https://srikanthyelam.github.io/sysdesign-consistent-hashing/)**

Built with React, TypeScript, Tailwind CSS and Framer Motion. It runs entirely in
the browser. Run the optional [.NET backend](backend/README.md) locally and the same
page can switch to a live cluster of real Redis servers, with health checks,
replication and a load test. On GitHub Pages that switch is disabled.

When one of four cache nodes was killed under 2,000 reads/s, the database took
2,155 extra reads with the ring and 4,282 with modulo
([how it was measured](backend/README.md#load-test)).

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

## What changes when a node is added or removed

Only the sorted list changes. A new node's virtual nodes are inserted, and a
removed node's are taken out. Key hashes and the search rule stay the same, and
so does every other entry in the list.

A small example with one point per server:

```text
Start:      [100 A, 400 B, 800 C]
Add D:      [100 A, 400 B, 600 D, 800 C]
Remove B:   [100 A, 800 C]
```

| Key hash | Start | D added | B removed (from the start) |
| --- | --- | --- | --- |
| 50 | A | A | A |
| 300 | B | B | **C** |
| 500 | C | **D** | C |
| 700 | C | C | C |
| 900 | A (wraps) | A | A |

- **Adding:** keys only move to the new node, never between existing ones.
- **Removing:** only the removed node's keys move, each to the next point clockwise.
- **Virtual nodes:** this happens at many places around the ring, so a new node
  takes a little from several servers, and a removed node's keys are usually
  shared among several.
- **Modulo:** there is no list. N itself changes, so most keys get a different
  remainder and move.

**Existing keys are looked up the same way.** The search runs again on every
lookup, against the current list. Its steps and the index it finds may differ,
but the owner changes only for keys in the affected slices. Above, key 700 finds
C at index 2 before D is added and at index 3 after, and still belongs to C.

**No key-to-server table is stored.** The owner is worked out on each lookup, so
clients only need the same list of servers and the same hash function.

**Cached data doesn't move by itself.** After D is added, lookups for key 500 go
to D, which doesn't have the value yet. A real system either copies it from C or
treats the first read as a miss and reloads it from the database. The simulator
treats values as copied when you add or remove a node, and as lost when a node
crashes.

The simulator rebuilds and re-sorts the whole list on every change, which is fast
enough for its maximum of 512 points. Inserting or deleting only the affected
points would give the same list.

## How it is organised

| Path | Responsibility |
| --- | --- |
| `src/hashing/` | Pure functions: MurmurHash3, ring construction, `lowerBound`, replicas, modulo, migration diffs |
| `src/engine/` | `ICacheClusterEngine`, with in-browser (`LocalClusterEngine`) and live (`RemoteClusterEngine`) versions |
| `src/hooks/` | Engine subscription, and the lifetime of pulses and highlights |
| `src/lib/` | Ring geometry, node colors, formatting |
| `src/components/` | The three panels and the SVG canvas |
| `backend/` | Optional live cluster ([README](backend/README.md)) |
| `fixtures/` | Expected placements, checked by the web and backend tests |

`src/hashing/` and `src/engine/` don't import React or touch the DOM.

## Connecting another backend

The UI depends only on `ICacheClusterEngine`. `getSnapshot()` and `subscribe()`
are synchronous, and every command returns a promise. The included backend uses
`RemoteClusterEngine`, which sends commands over HTTP and receives snapshots as
server-sent events. `src/Root.tsx` switches to it when you choose Live cluster.

Animations follow snapshot changes, so a change made by the server is highlighted
just like a click. `setReplication()` and `telemetry` are optional: their controls
appear only when an engine has them.

Another backend must use the same hash, seed and virtual node labels. Check it
against [`fixtures/placement.json`](fixtures/placement.json).
