# What a tool call costs along a long turn

Every tool call asks the run journal whether it was reported before, and how often its activity started. Both questions
read and parsed every event of the run, so each call of a long turn cost more than the one before. The journal
(`keysOf` in `plugins/runs/src/journal.ts`) now remembers where each key is and reads only the events since the last call.

```sh
node verification/bench/run-events/main.ts        # 1,000 calls
node verification/bench/run-events/main.ts 4000   # a longer turn
```

`measure.ts` runs one turn on a scratch database: a started report, one journaled activity and a finished report per
call, four events a call. To compare two versions, run it with each version of `journal.ts`.

## Numbers

2026-12-24, fleet worker `emi`, 1,000 calls (4,003 events), three rounds, run beside other unit tests, both versions on
the same base. Milliseconds of journal work per call, mean of each tenth of the turn, the range over the rounds:

| part of the turn          | before       | after        |
| ------------------------- | ------------ | ------------ |
| first tenth               | 1.8–3.6      | 1.6–3.4      |
| fifth tenth               | 5.4–7.1      | 1.5–2.2      |
| last tenth                | 9.9–12.5     | 1.5–1.8      |
| write-ahead log per event | 16.1–16.2 kB | 15.5–15.7 kB |

Nothing about what a tool call writes changed, so the small difference in the log is not a saving to count on.

A table of keys filled by triggers was measured first: 2.0–2.3 ms in the last tenth, but 19.8 kB of log per event (+22%),
because each key touches one more page.

## Limits

- The first call after a restart reads all the events of its run once.
- The tool itself does nothing here, so this is the journal's share of a call, not what a person waits for.
- Events are small. Larger bodies made the old read slower still.
