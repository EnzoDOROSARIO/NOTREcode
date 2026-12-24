# How fast the databases answer

Owner ask `bjksb58p` (2026-12-24): make every database faster in every way we can. This file is the half about reads, indexes and locks. What is
still written is in [disk-writes](disk-writes.md); the decisions are in [09-decisions](../09-decisions.md).

Statement times are the median on a copy of a real database (3.9 GB) on emi, with the file already in memory. Wall times are what callers waited
on the owner's server over 24 hours; they include waiting for other work, so they are not the cost of a statement.

Fixed first: finding a message by its correlation id, the subagent list of a thread without CLI subagents, and the same list for the turns of a page.

- [ ] Count statements: calls, rows, time and plan for each SQL text, cheap and off the hot path. Today SQL spans are dropped unless `includeDatabase` is on, so nobody can say which statement costs most (from bjksb58p) ^dbcnt7k2 state:open owner:agent #internal
- [ ] Give SQLite its table statistics as upkeep (`PRAGMA optimize` with an analysis limit): ANALYZE never ran on the owner's file. On the copy it took 211 ms and the undecided sagas read went from 49 to 17 ms (from bjksb58p) ^dbstat4m state:open owner:agent #internal
- [x] The subagent list of a page's turns read the messages of those turns: 5,463 s of wall time over 13,040 calls. The server now remembers how far a thread was looked through without a CLI subagent and reads what came since (from bjksb58p) ^dbturn5p state:done owner:agent #internal
- [ ] Attaching to a running agent reads messages: 2,604 s of wall time over 12,181 calls (`plugins/agent-runtimes/src/keeper/client.ts`). Find what it needs from them (from bjksb58p) ^dbkeep6q state:open owner:agent #internal
- [ ] `landing.history`, asked by the triggers, takes 3.8 s on average (1,367 calls). It reads the fleet ledger file, not a database; where the time goes is not measured (from bjksb58p) ^dbhst8r3 state:open owner:agent #internal
- [ ] `workstream.asks.get` takes 7.3 s on average (638 calls). It reads plan files and jj, not a database; where the time goes is not measured (from bjksb58p) ^dbask9s4 state:open owner:agent #internal
- [ ] The runs of a rare kind scan all runs, 30 ms against 0.2 ms for a common kind, and statistics do not change it (from bjksb58p) ^dbrare3t state:open owner:agent #internal
- [ ] Pruning the event bus by age scans the table, 3.8 ms: no index on `at`. An index costs a write per event, so weigh both (from bjksb58p) ^dbprn2v5 state:open owner:agent #internal
- [ ] Measure cache size, mmap, checkpoint size and read connections on a copy on cachyos and m1. None of cache size, mmap or temp store is set today (from bjksb58p) ^dbset7w6 state:open owner:agent #internal
- [ ] Look at the browser's IndexedDB and the landing queue's own stores: not measured yet (from bjksb58p) ^dbweb8x7 state:open owner:agent #internal
