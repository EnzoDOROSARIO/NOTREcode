# Long tasks while the model picker opens 300 models

```sh
node verification/src/scratch/main.ts up
node verification/src/scratch/main.ts notre -- config set ai-accounts.enabled true
node verification/src/scratch/main.ts notre -- config set agent-runtimes.enabled true
node verification/src/scratch/main.ts notre -- config set ai-accounts.cli "{\"copilot\":{\"binary\":\"/nonexistent/copilot\",\"models\":$(node -e 'console.log(JSON.stringify(Array.from({length:300},(_,i)=>`model-${String(i).padStart(3,"0")}`)))')}}"
node verification/src/scratch/main.ts notre -- ops run accounts.add '{"id":"copilot-1","kind":"copilot"}'
node verification/bench/picker-open/open.ts '<page url>' [runs=5]
node verification/src/scratch/main.ts down
```

Drives the scratch page in Chromium at 1440 × 900, a fresh browser profile per run. The Copilot profile's configured
catalog lists 300 ids, so no CLI runs. Each run opens the composer's model picker, waits for the last row, presses
ArrowDown 10 times and hovers 10 rows, then closes and reopens it. One JSON line; no timing assertion. The behaviour
(a reopen lists the last catalog at once, never an empty Loading list) is
`apps/web/test/picker-open-perf.system.test.ts`.

| field             | what it is                                                      |
| ----------------- | --------------------------------------------------------------- |
| `longestOpenMs`   | median over runs of the longest long task during the first open |
| `longestReopenMs` | the same during the reopen                                      |
| `worstMs`         | the longest long task of any run                                |

The claim it carries (owner round 13, r13-img4): no long task over 200 ms. A Playwright trace of the open with 304
rows found none past 58 ms even at a 6× CPU slowdown. This claim used to be an assertion in the system test; it moved
here because wall-clock assertions do not belong in tests (AGENTS.md Toolchain 7). Not measured since the move.
