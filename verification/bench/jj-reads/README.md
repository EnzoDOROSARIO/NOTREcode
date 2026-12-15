# jj reads: what a panel pays to read N workspaces

The owner's measurement on 2026-12-07: the Workspaces panel took 5.9 s because each row's `jj log` snapshotted its working
copy — one operation written per row, serialized on the repository lock — and 0.44 s with `--ignore-working-copy`. This
bench reproduces the shape with a real fixture and reports the two numbers that matter: milliseconds, and operations
written.

```sh
node verification/bench/jj-reads/run.ts [--workspaces 8] [--runs 5]
```

The fixture is a scratch jj repository with `--workspaces` secondary workspaces beside it, each holding a file no jj
command has recorded. Every sample dirties every workspace again, so a snapshotting read always has something to record.
Each series runs the three reads `workspaces.status` makes per repository (`status`, the `(@-)..@` log, the `@-`..`@`
summary diff), in order, one workspace at a time.

| series                 | what it runs                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `snapshot-per-read`    | the three reads as jj runs them by default: each one snapshots the working copy                       |
| `snapshot-then-ignore` | the status records the working copy; the log and the diff read that record (what the plugin does now) |
| `ignore`               | the three reads with `--ignore-working-copy` and no snapshot (a list of other workspaces' last state) |

Operations are counted with `jj op log --ignore-working-copy`: a counting read that snapshotted would record the very
operation the read under test then skips, and every sample would read zero.

## Numbers

2026-12-07, this Mac (M4, load average 11.3 while running), 8 workspaces, 5 runs per series, medians. One JSON line per
sample and one summary line; the bench never asserts on time.

| series                 | operations written | median time |
| ---------------------- | ------------------ | ----------- |
| `snapshot-per-read`    | 8                  | 1644 ms     |
| `snapshot-then-ignore` | 8                  | 1583 ms     |
| `ignore`               | 0                  | 1306 ms     |

What the numbers say, and what they do not:

1. The read that needs nothing from the working copy costs nothing: 0 operations instead of 8. That is the case for a
   row showing another workspace's last recorded state, and it is why the owner's panel went from 5.9 s to 0.44 s: eight
   operations on the repository lock disappeared, and no working copy was walked.
2. Recording once and reading afterwards (what the plugin does for `workspaces.status`) writes the same 8 operations, and
   its time here is within 4% of recording per read. In this fixture a working copy is one file, so the two extra
   snapshot walks it saves are cheaper than one process; the saving grows with the working copy, which is what a
   monorepo makes expensive. The fixture is deliberately small: spawn time (about 55 ms a call) is what this table mostly
   shows.
3. Operations are the metric because they are the part that scales and serializes: every one appends to the repository's
   operation log under the lock, so two panels reading at once queue behind each other and a landing waits behind both.
   A panel read that writes none never queues.
