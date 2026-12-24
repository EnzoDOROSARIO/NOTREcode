# What one count of the thread list costs

The server counts the threads of the sidebar again once runs have been quiet for a quarter of a second after a change,
at the latest two seconds after the first change it has not counted, and never twice at the same time for one viewer. Each count asked the database for the
newest run of every thread, twice (any run, and the agent's own turns), although one run had changed. The runs plugin now
remembers each thread's newest run and reads again only the threads whose runs were written since the last ask, by this
process or another.

```sh
node verification/bench/sidebar-counts/main.ts              # 535 threads, 14,700 runs
node verification/bench/sidebar-counts/main.ts 1000 40000   # more of both
```

Each ask first changes one run, then times `threads.counts`, and `runs.list` for the newest run of every thread. To
compare two versions, run it with each version of `plugins/runs/src/journal.ts`.

## Numbers

2026-12-24, fleet worker `cachyos` (load 14–24), 535 threads, 14,700 runs, 25 asks, middle value (95th percentile):

| per ask                           | before          | after         |
| --------------------------------- | --------------- | ------------- |
| `threads.counts`                  | 116 ms (192 ms) | 40 ms (64 ms) |
| newest run of every thread        | 39 ms (46 ms)   | 15 ms (33 ms) |
| newest agent turn of every thread | 54 ms (79 ms)   | 17 ms (37 ms) |

## Limits

- The first ask after a start reads every thread's newest run, as before.
- A thread whose newest run is still going is read again on every ask.
- The rest of a count (threads, read marks, facts) is unchanged and is now most of it.
