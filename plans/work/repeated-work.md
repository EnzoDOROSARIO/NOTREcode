---
work: plan
id: r3pwrk24
workstream: rcjhw814
short: Repeats
audience: internal
---

# Work done again for nothing (2026-12-24)

Owner's ask em3p4h8g. Counts are one hour of the live server's own totals; times are summed waiting, not CPU.

- [x] Ask lookups that arrive together share their reads of the work files (WH39) ^r3ask5hr
- [x] A counter anyone can read (`analytics.repeats`): the same operation, input and caller with the same answer within 1, 10 and 60 s, with the time and bytes it cost; off by default (ask em3p4h8g) ^r3pct7wn
- [ ] The counter sees operation calls only: the same git or jj command, file read, test file or typecheck done twice on two machines is not counted yet (ask em3p4h8g) ^r3cmd5sx
- [x] `processes.watch` read the whole process table every 2 s to see whether it changed: 1,217 of 2,013 `processes.list` calls and 2,852 s of waiting in an hour. The supervisor now marks each write and the watcher reads the table only then, or after 30 s. Scratch home, 30 quiet seconds: 15 → 1 reads, CPU 135 → 30 ms; an exit is still heard within 2 s. Needs a restarted supervisor (ask em3p4h8g) ^r3prw2dk
- [x] A chip asked the server for its id each time its message came back on screen, and "no such ask" was never kept: 249 of 260 lookups failed in an hour, 978 s waited, each reading 111 files (6.1 MB, 35 ms idle). The page now keeps that answer 10 minutes. The ids were not plan items, as first guessed: at most 2 of 12 in two busy threads were. Lookups saved an hour: still to be measured live (ask em3p4h8g) ^r3tem9qa
- [ ] A CLI start asks the disk the same thing again: 2,640 of 3,850 file calls in `doctor --json`, 718 of 1,703 in `threads list --json`; the time it costs is not measured (ask em3p4h8g) ^r3cfs6vb
- [x] The questions list read the whole `workstream.board` to draw its asks (162 of 355 board calls and 82 of 638 s in an hour): it now asks for the asks and no changelog. On this repository, median of 4: 877 → 574 ms, CPU 159 → 98 ms, 1.27 → 0.28 MB (ask em3p4h8g) ^r3brd4xz
- [x] `fleet.hosts` reads the whole landing queue on each call, 1,657 calls and 748 s an hour, and 99.9 % of its time was that read: `fleet.watch` now carries the hosts, so the status bar draws them and asks nothing (ask em3p4h8g) ^r3fht8mc
- [x] Each turn of a CLI agent made the server find and read every instruction file, then dropped them all, because the CLI reads them itself: 184 turns an hour waited 1,044 s for it. The turn now asks for what plugins add alone (`files: false`): 17 → 0 disk calls and 55 KB → 0.1 KB a turn; on an idle machine that is 1 ms, so the wait saved on the busy server is still to be measured (ask em3p4h8g) ^r3cnf5gy
- [ ] `config.resolve` waits 1,919 s an hour in 2,998 calls (p50 93 ms, p95 4.2 s), 999 of them the approval mode of a change an agent makes. Each is needed and costs up to two small reads of the thread's settings file, so the time is queueing, not repeated work. A cache could answer an old permission after another process edits that file: find what blocks the server first (ask em3p4h8g) ^r3cfg8wt

Rules: prefer removing the caller over adding a cache; a cache needs its invalidation tested; a reused test pass needs
identical inputs. Other threads own git and jj polling, the page's network, database statements and test selection.

Resume here: what blocks the server (^r3cfg8wt) next. Also turn `tracing.repeats` on for an hour on the live server (the orchestrator's call), then the rows by cost, each with its own before and after.
