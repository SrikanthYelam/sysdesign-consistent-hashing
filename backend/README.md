# Live cluster backend

The same simulator, driving real servers: a .NET service routes keys to Redis
containers, with Postgres as the database behind the cache. Use it to see what
the browser version can only imitate: real crashes, the delay before anyone
notices, misses that hit a database, and replicas that can disagree.

## Run

Needs Docker. Run these from the repository root.

```sh
docker compose -f backend/docker-compose.yml up --build -d
docker compose -f backend/docker-compose.yml down        # stop and remove
```

Open <http://localhost:8092> and choose **Live cluster** under *Execution mode*.
The same page also runs the in-browser simulator, so you can switch between the
two. The API is on port 8093. Both listen only on this
machine, because the API has no login. If a port is taken, set `WEB_PORT` or
`API_PORT`.

There are five Redis servers. Three start in the cluster and two are spares that
*Add Cache Node* brings in. Restarting the API resets the cluster.

## Things to try

1. **Crash a node.** The UI kills the Redis process. For about 1.5 seconds the
   node is still on the ring and its reads fall through to the database. Then
   health checks take it off the ring.
2. **Fail it from outside.** Run
   `docker compose -f backend/docker-compose.yml stop node-b`. Nothing tells the
   API, but the ring updates all the same. `start node-b` brings it back, empty.
3. **Lose nothing.** Set copies (N) to 2 and crash a node again. Reads still hit,
   because the next node clockwise has every value.
4. **Break a quorum.** Set N=3, R=2, W=2 and stop two nodes. Reads then
   report that the quorum wasn't met and use the database.

## Load test

```sh
docker compose -f backend/docker-compose.yml run --build --rm bench
```

For each strategy it warms the cache, sends reads at a fixed rate, kills one of
four nodes after 5 seconds and watches for another 15. It resets the cluster, so
don't use the UI meanwhile. `RATE`, `KEYS` (up to 20,000) and `RUNS` can be set as
environment variables.

Median of three runs on a laptop, with everything on one machine: 2,000 reads/s
over 5,000 equally popular keys, 64 vnodes, one copy per key.

| From the crash to the end | Ring | Modulo |
| --- | ---: | ---: |
| Lowest hit rate in one second | 71.5% | 46.2% |
| Seconds until the hit rate is back to 95% | 5 | 8 |
| Database reads | 2,155 | 4,282 |
| Peak database reads per second | 570 | 1,077 |
| Worst p99 latency | 15.5 ms | 17.7 ms |

Both strategies lose the dead node's keys. Modulo also sends most of the
*surviving* keys to a different node, so about twice as many reads reach the
database. Latency barely differs here because Postgres answers these small reads
quickly. A database close to its limit would feel the difference.

## Look at the data

Neither Postgres nor Redis has a port open to your machine, so run their command
line tools inside the containers. Run these from the repository root.

### Postgres

```sh
# Interactive shell (\q to quit)
docker compose -f backend/docker-compose.yml exec postgres psql -U postgres

# One query
docker compose -f backend/docker-compose.yml exec postgres psql -U postgres -c "select key, version, value from origin where key not like 'loadtest:%' order by key"
```

There is one table, `origin`:

| Column | Meaning |
| --- | --- |
| `key` | Primary key: a demo key such as `user:4092`, or `loadtest:1` to `loadtest:20000` |
| `value` | The value |
| `version` | Goes up by one each time the key is written. Replicas keep the copy with the highest version |

The database is in an unnamed Docker volume, mounted at `/var/lib/postgresql` in
the container. It lives inside Docker's own storage, not in a folder you can open.
Nothing in it needs keeping: the API creates the table and the load-test rows when
it starts, and *Reset Cluster* deletes the demo keys.

`down` leaves the volume behind unused, and the next `up` starts with a new one.
To remove the volumes too:

```sh
docker compose -f backend/docker-compose.yml down -v
```

### Redis

Each cache node has its own container, `node-a` to `node-e`.

```sh
docker compose -f backend/docker-compose.yml exec node-a redis-cli --scan            # keys on Node-A
docker compose -f backend/docker-compose.yml exec node-a redis-cli hgetall user:4092  # one key, empty if Node-A doesn't hold it
```

Each key is a hash with two fields: `v` (the version) and `d` (the value). Redis
keeps nothing on disk, so a crashed or restarted node comes back empty.

Comparing nodes shows the cluster at work. With two copies per key, each key is on
two nodes. After a crash, keys that were read again reappear on their new owner.

## How it works

| Project | Responsibility |
| --- | --- |
| `CacheRing.Core` | Hashing, placement, quorum reads and writes, health rules, moving keys. No Redis or HTTP |
| `CacheRing.Api` | Redis and Postgres adapters, HTTP commands, live event stream |
| `CacheRing.Bench` | The load test |
| `CacheRing.Tests` | Tests with in-memory nodes |

- **Same placement as the browser.** Both test suites check
  [`fixtures/placement.json`](../fixtures/placement.json), generated by the web
  app, so the C# and TypeScript code must choose the same nodes.
- **Writes** go to the database, which assigns a version, and then to all N
  replicas. The quorum is met when W of them confirm.
- **Reads** ask all N replicas and return the newest value once R have answered.
  A miss counts only when every replica that answered has nothing. The value is
  then read from the database and cached again. Replicas with missing or older
  values are repaired.
- **Health checks** ping each node every 500 ms. One failure marks it *not
  responding*. Three in a row take it off the ring. One success brings it back,
  emptied first so old values can't return.
- **Planned changes** copy keys to their new nodes before switching the ring, so
  they cause no misses. This covers the keys shown in the UI. Load-test keys are
  reloaded on their next read.
- **The last active node** stays on the ring even when it fails, so every key has
  an owner. Its reads use the database.
- **Crash and Recover** don't need access to Docker. A small loop in each
  container waits for a signal after Redis exits, then starts it again.

### Limits

This is a demonstration, not a production cache. There is a single API instance
that holds the membership in memory, so the questions of several routers
disagreeing, or the router itself failing, are not covered.

## Develop

Run the tests in Docker, so no .NET SDK is needed:

```sh
docker build -f backend/Dockerfile --target test .
```

With the .NET 11 SDK, `dotnet test backend/CacheRing.slnx` works too.

To work on the UI, start the cluster as above, run `npm run dev` and choose Live
cluster. The dev server forwards `/api` to port 8093.

### API

All paths start with `/api/cluster`. Rejected commands return 409 with the reason
in `detail`.

| Request | Purpose |
| --- | --- |
| `GET /` | Current snapshot |
| `GET /events` | Server-sent events: `snapshot` on change, `telemetry` every second |
| `GET /cache?key=user:4092` | Read a key |
| `PUT /cache` `{"keys": ["user:4092"]}` | Write keys |
| `PUT /mode` `{"mode": "ring"}` | `ring` or `modulo` |
| `PUT /vnodes` `{"count": 12, "continuing": false}` | Virtual nodes per server |
| `PUT /replication` `{"replicas": 3, "readQuorum": 2, "writeQuorum": 2}` | N, R and W |
| `POST /nodes`, `DELETE /nodes/Node-D` | Add a spare node, remove a node |
| `POST /nodes/Node-B/crash`, `.../recover` | Kill or restart its Redis process |
| `POST /reset` | Back to the starting cluster. Keeps the routing mode |
