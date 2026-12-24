# How long archiving finished runs holds up the server

Finished runs past their age are written to a packed segment before they are deleted, fifty at a time. The sweep read all
events of the fifty runs in one statement and packed them on the main thread, so nothing else was answered meanwhile. It
now reads 50 events at a time, lets waiting work go first between two reads, and packs beside the main thread. The archive
of old messages does the same.

```sh
node verification/bench/archive-sweep/main.ts       # 50 runs of 400 events
node verification/bench/archive-sweep/main.ts 200   # more runs
```

A timer due every millisecond notes how late it fires while one archive is written. To compare two versions, run it with
each version of `plugins/runs/src/run-archive.ts` and `packages/storage/src/cold-segments.ts`.

## Numbers

2026-12-24, fleet worker `emi` (load 12–15), 50 runs of 400 events of about 800 bytes, three rounds, beside other unit
tests:

| per archive                   | before         | after     |
| ----------------------------- | -------------- | --------- |
| longest time nothing else ran | 2,917–3,758 ms | 39–82 ms  |
| second longest                | 159–179 ms     | 29–49 ms  |
| whole archive                 | 3.5–4.3 s      | 4.5–5.0 s |

The archive itself takes a little longer; it runs in the background, and others are answered in between.

## Limits

- The database was in memory cache. From a cold disk one read of 50 events still waits for the disk on the main thread.
- One very large row is still read, encoded and joined in one go, and so is the text of a whole segment.
- The deletion after the archive is not in these numbers: it is one transaction for each run, as before.
