# Events bus benches

What the bus costs to write, read and keep, measured next to the code. Each script prints numbers and never asserts on
time; the claims they support are held by the tests beside the plugin.

```sh
taskset -c 0-3 node packages/events-bus/bench/publish.ts            # one event, publish to subscriber, three backends
taskset -c 0-3 node packages/events-bus/bench/cost.ts               # idle follower CPU and reads, bytes per event, latency
taskset -c 0-3 node packages/events-bus/bench/append-breakdown.ts   # which layer of one publish costs what
```

## Which layer of a publish costs what (2026-11-29)

`append-breakdown.ts` times one layer at a time — the bare `INSERT`, the same with the row decoded, with the `Clock`
read, the transport's `append`, and a whole `publish` through the bus — plus one subscriber pull after 100 publishes.
Measured on emi-wsl (AMD Ryzen 7 3800X, WSL2/ext4, Node 24.22.3), cores 0-3, 3 000 events per layer after 500 warm-up
events, medians; the box carried another session's load at 8-12 during the pass.

| Layer                                 | µs per event |
| ------------------------------------- | ------------ |
| `INSERT … RETURNING offset`           | 26-32        |
| + row decoded by a Schema             | 27 (+0-1)    |
| + `Clock.currentTimeMillis`           | 31           |
| `transport.append` (all of the above) | 32           |
| `bus.publish`: encode, append, ingest | 64-77        |
| one pull of 100 events, per event     | ~0.5-1       |

What it says, and what it rules out:

1. **The commit, not the query, is the cost.** The same `INSERT` inside one transaction is 10.1 µs against 24 µs
   autocommit (`sql.withTransaction` over 100 inserts, median of 20 batches on the same pass): roughly 14 µs of every
   append is the WAL commit. Only batching appends into one transaction moves that, and batching changes what
   "publish returns once it is durable and visible to local subscribers" means — so it is a design decision, not a
   drive-by fix.
2. **The Schema decode is free where the JIT runs.** The bench enables `effect/schema/SchemaJITCompiler/enable`, first
   thing, the way `apps/cli/src/start.ts` does; with it a decode of the returned row is inside the noise (0-1 µs).
   Without it the same decode costs 21 µs per event, which is why a profile of a source bench overstates this path and
   a bundle profile does not.
3. **Reading is not the problem.** One pull of 100 events is 93-107 µs of wall for all 100 (~1 µs/event), so a
   subscriber's read path is two orders of magnitude below the write path. The 2026-11-29 change that made `wait` an
   index lookup (`plans/03-harness.md`, "Event bus wait") already took the idle follower cost out of this picture.
4. **`RETURNING offset` is not worth removing.** A plain `INSERT` measured 43.6 µs against 50 µs for the `RETURNING`
   form in one interleaved pass, but across three rounds the pair read 51/44.5, 59/40.7 and 45.3/24.9 µs: the spread
   swamps the difference, and Effect SQL exposes no public path to `lastInsertRowid`, so the append would need a second
   statement to learn its offset. Dropped as noise.

The same pass at load 25 read every layer 50-90 % higher (insert 51-92 µs, publish 78-89 µs) with the same deltas
between layers: on this box only paired measurements mean anything, and the layer deltas are the signal.
