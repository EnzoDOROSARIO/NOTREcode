---
work: plan
id: dbspacew
workstream: rcjhw814
short: Dbspace
audience: internal
---

# What the database keeps, and how much space it takes

The owner's request, 2026-12-24: "lets giga optimize every db we have in all the different ways possible". This file is the storage half: rows,
columns, archives and compaction. Statements, indexes and how often things are written are the other half; what still writes is in
[disk-writes](disk-writes.md). The decision for the first slice is in [09-decisions](../09-decisions.md), "What runs repeat is stored once".

Figures: a copy of the owner's database, 2026-12-24 at about 10:33, 3,687 MiB in pages. Sizes in MiB.

| Table | Size | What fills it |
| --- | --- | --- |
| `messages`, with its indexes | 2,352 | parts 1,608: tool results 1,010, tool calls 195, step markers 179, reasoning 108, subagents 60, text 44 |
| `run_records` | 279 | the same plugin and tool lists again; about 48 once `runs.shareLists` is on |
| `run_events` | 226 | not split further yet |
| `run_activities` | 218 | step results, moved to an archive after 7 days |
| usage | 195 | one row per model call |
| thread search | 143 | a second copy of the text it indexes |
| `runs` | 85 | the same plugin lists again; 31 once `runs.shareLists` is on |

The parts of messages grew by 144 to 361 a day from 2026-12-20 to 2026-12-23. The archive of old runs is only written so far: 0 of 167 archived
runs and 0 of 45 usage segments were ever restored. Its readers are fork, replay, inspect and `usage.restore`.

The change of the lists survives a kill: on a copy (2026-12-25, a real server without a network) it was killed halfway there and halfway back,
and each next server went on from the stored place. All 141,769 rows were the same after each round.

Left, largest gain first. Every item comes from the owner's request above:

- [ ] Switch `runs.shareLists` on for the owner's server: the orchestrator does it once a build with the reader has been live for a day without trouble and the build before it has the reader too (09-decisions, "What runs repeat is stored once"). It takes 351 to 79 MiB on a copy. Longest stop on a busy host: 56 and 790 ms there, 195, 191 and 392 ms back; cause open: disk or low priority. 50 ms is not proven: measured again only on a quiet disk, when the orchestrator asks ^dbshr9wn state:open owner:agent #internal
- [ ] Message parts are stored compressed once a thread is quiet. On a 28 MB sample zstd left 48% per row, 37% with a shared dictionary, 33% in 32 KB blocks: an estimated 830 to 1,150 MiB saved. Built and tested (bookmark `db-space-messages-compressed`), on hold until ^dbshr9wn has been on for a week: a stop of 4,066 ms was seen without the pass beside 1.5 GB files, so the measurement cannot yet tell the pass from the disk ^dbzp4rts state:open owner:agent #internal
- [ ] A message's `chain` and `author` are stored once per distinct value: 140 MiB of text, 2,796 and 3,704 distinct values ^dbchn3a7 state:open owner:agent #internal
- [ ] Search over past sessions keeps an index without its own copy of the text (`sessions_fts`); its rows also get a key, see ^dbfts8k2 in [database-speed](database-speed.md). The thread search half is done: e50ae1b49a4e on main, 150 to 84 MiB on a copy ^dbftsx2n state:open owner:agent #internal
- [x] A read-only operation reports the size of each table, its free space and its growth per day, so the next large writer is seen without a copy. Done 2026-12-24: b3c21ae903b9 on main ^dbszrpt4 state:landed owner:agent rev:b3c21ae903b9 #internal
- [ ] The freed pages go back to the disk: one `runs.compactDatabase`, which needs the owner's OK and twice the database in free disk, 7.5 GB, where the Mac had 11 GB free. Run it after the slices above, once ^dbvacm5k state:open owner:agent #internal
- [ ] An option, off by default, deletes the output of old tool calls, with a preview of what would go. Only if compression is not enough ^dbtrm6wq state:open owner:agent #internal
- [ ] `run_events` (226 MiB) split by kind of event, then the largest kind made smaller ^dbevt8hj state:open owner:agent #internal
- [ ] Backups take 1.3 GB, and a 188 MiB copy of the usage table from 2026-12-17 looks left over. Ask the owner before deleting it ^dbbkp9cy state:open owner:agent #internal
- [ ] Not measured yet: browser storage outside one Chrome profile, Durable Object storage, and the landing and fleet ledgers ^dbmsr3ve state:open owner:agent #internal
- [ ] The `sql-plans` check misses a statement put together from a function's fragment: the search check grouped by `m.id`, so every piece of 200 walked the ids of all 798,746 messages (120 ms instead of 1.6), and the check stayed green. Read such statements too, or name them as unread ^dbgrp5wk state:open owner:agent #internal
- [ ] A stop named the wrong work: after a traced call ended, what ran next untraced, its statements too, was counted for the span around that call until traced work ran again. Found on the stop of 646 ms at 04:14:32 on 2026-12-26, read as `shell-hook check`. The recorder now looks after each step whether the fiber is still under its tracer; time that belongs to nobody is `unnamedMs` ^dbstpw7k state:built owner:agent #internal
- [ ] Spans of a plugin's background work never reach `traces.list`: the store's tracer is given to operation calls only, so `runs convert lists` and `threads search check` are kept nowhere. Shown by a test (2026-12-26). The stop recorder does use their names as the sender of a statement ^dbbgsp4n state:open owner:agent #internal
- [ ] Drop `decode_ms` and `decode_tokens` from `usage_hours` and `usage_thread_sums`: no figure is made from them since the speed under the message box has its own time (`023_usage_output_ms`), and new rows hold 0 there. Not started. To prove first: what the archived hours lose for good, because their calls are gone; how long the drop holds the server on a database of the live size, since it rewrites both tables; and the owner's yes (ask hn3zs4c5) ^dbdecms4 state:open owner:agent #internal
