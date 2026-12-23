# What should a test of an operation start, and how do we keep the suite fast?

**Recommendation.** Test a decision as a plain function of plain values, and keep one or two real flows beside it whose
output is compared with the values the plain cases use. Do not share one booted runtime between cases to save time in
files that boot a handful of plugins: the boot is not where their time goes. The rules for writing one are in
[verification/README.md](../verification/README.md#writing-a-fast-test).

Proving ground: `plugins/integration-queue`, 84 unit test files. Its files took 153 s of file time before and 92 s after
the first fourteen changes (measured in separate runs, the second on cachyos with four workers at load 17 to 19); three more changes are timed below.

## The three designs

| Design                                                 | What it can save per case (measured, emi-wsl, load 5 to 10)       | Verdict here                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| The operation's own layers, in-memory database         | 10 to 12 ms: a store alone 7 to 9 ms, a three-plugin kernel 19 ms | Use it when a case needs only the store                                  |
| One runtime per file, a savepoint rolled back per case | at most 19 ms in memory, 38 ms on a file; the rollback is 0.1 ms  | No: state outside the database and background fibers are not rolled back |
| Decisions as plain functions, a few real flows beside  | the whole flow: 150 to 900 ms                                     | Yes                                                                      |

The savings of the first two are upper limits read from a measured boot; no file was converted to them to confirm it.
They are for small kernels. A file that boots every built-in plugin pays far more per boot, so there a shared
runtime can still be worth it.

What a case really pays for: one of our Node commands 435 ms (it imports `effect`; a bare Node start is 27 ms), git 4 ms.

| File, whole run on emi-wsl, one worker | Before, s        | After, s      | Planted faults caught, before / after |
| -------------------------------------- | ---------------- | ------------- | ------------------------------------- |
| `fleet-thread`                         | 14.5, 13.4, 17.4 | 8.7, 8.2, 9.7 | 19 / 19 of 19                         |
| `fleet-lane-decisions`                 | 8.3, 8.4, 9.6    | 5.0, 5.0, 6.6 | 13 / 13 of 13                         |
| `lander-rebase-resolve` (product fix)  | 4.8, 4.2         | 3.1, 2.9, 3.4 | not planted: the test is unchanged    |

## What others do

- **SQLite** injects faults below the code, through its file and memory layers, and runs about 304,700 "veryquick"
  cases in a few minutes (claimed, <https://www.sqlite.org/testing.html>). We plant faults by hand and per change.
- **Tokio** and **Trio** jump a paused clock forward when nothing else can run
  (<https://docs.rs/tokio/latest/tokio/time/fn.pause.html>, <https://trio.readthedocs.io/en/stable/reference-testing.html>).
  Adopted: `IdleTime`.
- **Rails** rolls a transaction back after each test (<https://guides.rubyonrails.org/testing.html>). Rejected here, above.
- **pgtestdb** copies a migrated template per test: 98 ms each, and a suite of 14.5 s became 51 s (measured by its
  reviewer, <https://brandur.org/fragments/pgtestdb>). We copy a template already.
- **Bazel** gives a test a size with a time limit and can warn when size and time disagree, without failing
  (`--test_verbose_timeout_warnings`, <https://bazel.build/docs/user-manual>). The model for the report below.

## Proposal: a size report on the main check (off)

The record of a full run holds one duration per file, not per case, so the size is per file: small up to 1 s, medium up
to 5 s, large above. The report would name two things after a full run on main, and never fail it:

1. **New and large:** a file the record did not know that takes over 5 s and gives no reason.
2. **Grown:** a known file that was at most 5 s and took over 7.5 s in two calm full runs in a row.

Times are divided by the run's median ratio to the reference, over the files of 250 ms or more, so a faster host does not
count as a faster test. A run whose files took over 1.5 times their known total is skipped, as `holdDurations` already
calls it overloaded.

Replayed on four full runs of 2026-12-22 and 23 (3,038 files in all three calm ones):

| Rule for "grown"                      | One calm run | Two calm runs in a row | The overloaded run |
| ------------------------------------- | ------------ | ---------------------- | ------------------ |
| over 5 s                              | 43 and 66    | 30                     | 134                |
| **over 7.5 s**                        | 12 and 14    | **7**                  | 72, so skip it     |
| over 7.5 s, on the smoothed durations | 34 and 16    | does not apply         | 31                 |
| twice as slow and 1 s more            | 64           | 20                     | 297                |

"New and large" would have named 40 of the 149 files added since the first of these runs: new files, not growing ones, are where the
suite gets slower.

**Not shown yet:** that it never flakes. Three calm runs give one pair to judge, and the 7 names may be real growth or
noise. It should first write its lines to the main check's log for ten calm runs; switch it on when no name comes
and goes. It stays off until the orchestrator agrees.
