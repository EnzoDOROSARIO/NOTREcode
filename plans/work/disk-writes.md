# What still writes to the disk

Owner asks `76kk9r3v` and `c2gp1z5t` (2026-12-24): find everything that keeps writing, and fix it from the top. The decision is in
[09-decisions](../09-decisions.md), "Bookkeeping writes only what changed".

Figures: the owner's Mac over 75 s on 2026-12-24 at about 00:27, read only, before any fix, both servers together. A table's figure is
its share of the database log, which was 113.7 MB a minute in total. Figures from emi are one run each.

Fixed first, because they were the largest or the cheapest: stored spans, trigger positions, the cached board, the terminal's first-frame file
and how often the log is copied back. What is left, largest effect first:

- [ ] The terminal UI attaches to the `notre serve` already running on the same home instead of starting a second full server on the same database (`apps/cli/src/shared-server/attach.ts` never reads `served.json`; the second server wrote 56 MB a minute) ^xsfwpyvf state:open owner:agent #internal
- [ ] A stored message writes less: find which `messages` indexes and which whole-row rewrites cost the 12.8 MB a minute (76 MB in 30 s with 20 busy agents on emi) ^hz5zqj4r state:open owner:agent #internal
- [ ] A bus event writes less: find why `bus_events` costs 9.2 MB a minute (about 73 MB in 30 s with 20 busy agents on emi). A stored message's two events (message, thread) have different readers, so both stay, in one write instead of two ^wct7kryr state:open owner:agent #internal
- [ ] A thread or run row is rewritten only when a field a reader uses changed: `threads` 4.6 and `runs` 3.7 MB a minute ^9q2y0n2w state:open owner:agent #internal
- [ ] Tables with AUTOINCREMENT rewrite the `sqlite_sequence` page on every insert (5.4 MB a minute): keep it only where an id must never be reused ^yhk15nqm state:open owner:agent #internal
- [ ] The trace totals (`trace_hourly`, `trace_durations`, 3.3 MB a minute) are saved once per interval, not once per batch of spans ^gp3bmx1n state:open owner:agent #internal
- [ ] Find what writes the rest of the disk on the owner's Mac: 2.7 to 4.3 GB a minute in total, most of it from system processes that cannot be read without root ^hezab9hh state:open owner:agent #internal

Small and left alone: agents' session files and keepers (0.5 to 2 MB a minute each) and `jj` commands (1 to 9 while one runs).
