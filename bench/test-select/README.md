# Test selection: five selectors on ten real commits

Which tests should run for a change, and should maocode build that answer itself or reuse a tool? This bench plants
one regression in each of ten commits from `main` (2026-11-29), finds which unit test files catch it by running the
whole unit project, and scores five selectors against that ground truth: how many files each picks, how long it takes
to pick them, what running them costs, whether they include a file that catches the bug, and how much of what they
pick is needed.

Host: `emi-wsl`, WSL2 on x86_64, 16 cores, 25 GiB, Node 24.22.3, Vitest 5.1.1 (`--project unit`: `pool: 'threads'`,
`isolate: false`, `maxWorkers: 6`), a clean `git worktree` of `origin/main` at `6b54ff08`. The host is shared with
other agents: the load average ran between 6 and 78 over the night and WSL restarted twice, so wall times are noisy;
CPU seconds are steadier. The quiet reference is the first full unit run at `6b54ff08`: 896 files, 241 s wall,
1 520 s CPU, 19 files already red on Linux.

## Verdict

| Tool                                         | Verdict                          | Why, in numbers                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vitest `experimental.recordDependencies` (c) | **Reuse: it is the runtime map** | Caught 8/8 catchable bugs, 0 false-safe; median 116 files picked (296 for the static walk), 0.9 s to answer (5.1 s), 488 s CPU to run (843 s; the full run 1 932 s). One full run with `--experimental.recordDependencies` writes the records; `vitest list --changed` answers from them. It is what the `p4-test-select` prototype was building, inside the runner.                  |
| `vitest related` / `--changed` (a)           | **Reuse as the fallback**        | Same 8/8, 0 false-safe; it is what (c) answers through and what a file with no record gets. Lists without running (3–9 s).                                                                                                                                                                                                                                                            |
| oxc graph, `@astahmer/module-graph` (b)      | **Do not use as the selector**   | Same files as (a) on 9 of 10 commits; on the config commit it picked only the test importing the changed JSON (right here by luck: the change also decides which files run, which no import graph sees). A dependency plus 3–9 s of graph build for an answer Vitest already gives. Stays an analysis tool (modviz).                                                                  |
| land's recorder, as-is (d)                   | **Do not reuse**                 | Vitest reads the contents of every test file at start, so any commit that touches a test file (9 of these 10) reruns every unit. Recording costs 100–170 s per test file under `strace` (1.9 s plain); eBPF needs root; pnpm's prune stamp and Vitest's caches had to be removed before anything carried; no license. On the one commit with no test change it was as precise as (c). |
| Combo (e)                                    | **Not worth building now**       | Equal to (c) on every commit; the extra layers (static graph for added files, land's reads of data files) changed no catch. Reopen with the first measured miss of (c): a data file read through `fs` or a child process.                                                                                                                                                             |

## Method

1. **Commits.** Ten from 2026-11-29's `main`, one per kind the owner asked for: CLI, kernel, two plugins, web, a data
   file a unit test reads, a config file, a new file, and two packages. The planted regression is one edit to a line
   the commit itself changed (table below). For a data or config file the edit is in that file.
2. **Ground truth.** On the commit with the bug: the whole unit project; the files that failed, rerun three times with
   the bug (re-planted before each run, because some tests rewrite the artifact they compare) and twice without it;
   then each survivor alone, alternating bug / no bug, twice each. Only a file that failed every time with the bug and
   passed every time without it counts. The single-file step mattered: a subset rerun changes the load, and two files
   (`agent-modes.test.ts`, `w2.test.ts`) passed every batch filter as flakes before failing it.
3. **Selectors**, each asked on the tree with the bug, against the parent commit:
   1. **(a) `vitest related`**: `vitest list --project unit --changed HEAD~1 --filesOnly`, Vitest's static walk of
      its module graph (`--changed` and `related` share it).
   2. **(b) oxc graph**: `@astahmer/module-graph` 0.14.4 over every non-system test file, workspace packages followed,
      type-only edges skipped, reverse closure of the changed files (the walker is `MODULE_GRAPH_WALKER` in [harness/bench.py](harness/bench.py)).
   3. **(c) runtime map**: Vitest 5.1's own `experimental.recordDependencies`. The whole unit project ran once on the
      parent with `--experimental.recordDependencies`, which records the modules each test file loaded; the same
      `vitest list --changed HEAD~1` then answers from those records. The owner's prototype (`poc/test-select`,
      branch `p4-test-select`) is not on `origin`, so it could not be run; this is the same idea, shipped by Vitest.
   4. **(d) land, as-is**: ataraxy-labs' recorder (`land-action/bin/inspect`, run locally for evaluation, not
      vendored), `--sensor strace` (eBPF needs root), one unit per test file. Recording costs 100–170 s per test file
      here (1.9 s without the recorder), so it ran on three commits (CLI, fleet, data: 19–33 min each), recording a
      stratified sample on the parent (every ground-truth file, 20 from the other selectors' union, 20 from the rest)
      and answering `check --dry-run` on the commit with the bug; the selected count is scaled from the sample. On
      the other seven its answer is derived from finding 4 (every unit reads every test file, and each of those
      commits changes one), marked "derived".
   5. **(e) combo**: (c), plus (b) when the commit adds a file, plus the units whose land record read a changed
      non-module file. No toolchain file (`vitest.config.ts`, `package.json`, the lockfile) changed in these ten.
4. **Cost.** "Select s" is the wall time of asking. "Run" is a real run of exactly that file set on the tree with the
   bug ([harness/calibrate.py](harness/calibrate.py)); a set that was not run is modeled from the full run's per-file
   times and marked ≈ (the model overestimates on this host: the full runs it scales were taken at load 30–78).
5. **Scores.** _Caught_: the selection contains a ground-truth file. _Precision_: ground-truth files selected ÷ files
   selected. _False-safe_: the full run catches the bug and the selection holds no file that does.

## Results

Medians over the ten commits; recall, precision and false-safe over the eight whose bug a unit test catches.

| selector             | median selected | median select s | median run wall s | median run CPU s | caught (commits) | median recall | median precision | false-safe |
| -------------------- | --------------- | --------------- | ----------------- | ---------------- | ---------------- | ------------- | ---------------- | ---------- |
| full unit run        | 872             | —               | 395               | 1932             | 8/8              | 1.00          | 0.001            | 0          |
| (a) `vitest related` | 296             | 5.1             | 175               | 843              | 8/8              | 1.00          | 0.007            | 0          |
| (b) oxc graph        | 213             | 6.5             | 136               | 718              | 8/8              | 1.00          | 0.015            | 0          |
| (c) runtime map      | 116             | 0.9             | 83                | 488              | 8/8              | 1.00          | 0.016            | 0          |
| (d) land, as-is      | 867             | 10.2            | 395               | 1932             | 8/8              | 1.00          | 0.001            | 0          |
| (e) combo            | 116             | 0.9             | 83                | 488              | 8/8              | 1.00          | 0.016            | 0          |

Per commit:

| commit     | kind      | planted in                                                 | edit                                                                                                                                                                   |
| ---------- | --------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `c9cfbc4a` | CLI       | `apps/cli/src/errors.ts`                                   | `error.hint ?? deniedHint` → `deniedHint`                                                                                                                              |
| `e4254038` | kernel    | `packages/kernel/src/boundary.ts`                          | `hint: hintOf(encoded) ?? errorHints.failed(operation.id)` → `hint: errorHints.failed(operation.id)`                                                                   |
| `cadef73d` | plugin    | `plugins/spaces/src/search.ts`                             | `` order: `(${perTerm.join(' + ')}) DESC, updated_at DESC` `` → `order: 'updated_at DESC'`                                                                             |
| `5d1d83d8` | plugin    | `plugins/fleet/src/coordinator.ts`                         | `while (inFlight(session) > 0 && session.status === 'live')` → `while (inFlight(session) > 1 && session.status === 'live')`                                            |
| `1a407aca` | web       | `apps/web/src/web/views/islands/triggers-component.ts`     | `model.pending === trigger.id \|\| model.firesFor !== trigger.id` → `model.pending === trigger.id`                                                                     |
| `60ef781e` | data file | `apps/cli/artifacts/render-parity/plugins-revert-same.txt` | `version 2 is already serving` → `version 2 is already served`                                                                                                         |
| `c829a699` | config    | `tooling/quarantine/quarantine.json`                       | `"entries": []` → `"entries": [{"file": "apps/cli/test/headless.test.ts", "name": null, "owner": "", "since": "2026-10-01", "reason": "planted", "issue": "planted"}]` |
| `d8e7150a` | new file  | `apps/web/src/web/ui/work-status.ts`                       | `if (facts.state === 'paused') return 'paused'` → `if (facts.state === 'paused') return 'waiting'`                                                                     |
| `df670b44` | package   | `packages/runtime-contracts/src/cli-settings.ts`           | `Schema.Record(Schema.String, Schema.NullOr(Schema.String))` → `Schema.Record(Schema.String, Schema.String)`                                                           |
| `8c4ad3be` | package   | `packages/plugin-host/src/plugin-host.ts`                  | `if (Object.keys(files).length === 0)` → `if (Object.keys(files).length === -1)`                                                                                       |

Scores (`≈`: scaled from land's sample, or modeled from the full run's per-file times; `—`: land not run, the answer derived from finding 4):

| commit     | kind      | caught by | selector                  | selected | select s | run wall s | run CPU s | caught | precision |
| ---------- | --------- | --------- | ------------------------- | -------- | -------- | ---------- | --------- | ------ | --------- |
| `c9cfbc4a` | CLI       | 3 file(s) | full unit run             | 873      | —        | 935        | 2629      | yes    | 0.003     |
|            |           |           | (a) `vitest related`      | 131      | 6.0      | 85         | 531       | 3/3    | 0.023     |
|            |           |           | (b) oxc graph             | 131      | 7.8      | 85         | 531       | 3/3    | 0.023     |
|            |           |           | (c) runtime map           | 131      | 1.0      | 85         | 531       | 3/3    | 0.023     |
|            |           |           | (d) land, as-is (sampled) | ≈873     | 10.2     | ≈935       | ≈2629     | 3/3    | 0.003     |
|            |           |           | (e) combo                 | 131      | 1.0      | 85         | 531       | 3/3    | 0.023     |
| `e4254038` | kernel    | 2 file(s) | full unit run             | 772      | —        | 340        | 1780      | yes    | 0.003     |
|            |           |           | (a) `vitest related`      | 636      | 4.6      | 332        | 1436      | 2/2    | 0.003     |
|            |           |           | (b) oxc graph             | 635      | 4.1      | 306        | 1348      | 2/2    | 0.003     |
|            |           |           | (c) runtime map           | 630      | 0.5      | 297        | 1260      | 2/2    | 0.003     |
|            |           |           | (d) land, as-is (derived) | ≈772     | —        | ≈340       | ≈1780     | 2/2    | 0.003     |
|            |           |           | (e) combo                 | ≈637     | 4.1      | ≈418       | ≈1458     | 2/2    | 0.003     |
| `cadef73d` | plugin    | 2 file(s) | full unit run             | 863      | —        | 319        | 1746      | yes    | 0.002     |
|            |           |           | (a) `vitest related`      | 297      | 6.8      | 162        | 812       | 2/2    | 0.007     |
|            |           |           | (b) oxc graph             | 297      | 6.9      | 162        | 812       | 2/2    | 0.007     |
|            |           |           | (c) runtime map           | 29       | 0.8      | 8          | 39        | 2/2    | 0.069     |
|            |           |           | (d) land, as-is (derived) | ≈863     | —        | ≈319       | ≈1746     | 2/2    | 0.002     |
|            |           |           | (e) combo                 | 29       | 0.8      | 8          | 39        | 2/2    | 0.069     |
| `5d1d83d8` | plugin    | 0 file(s) | full unit run             | 877      | —        | 320        | 1746      | —      | 0.000     |
|            |           |           | (a) `vitest related`      | 307      | 8.0      | 187        | 874       | —      | 0.000     |
|            |           |           | (b) oxc graph             | 307      | 6.8      | 187        | 874       | —      | 0.000     |
|            |           |           | (c) runtime map           | 12       | 1.0      | 6          | 27        | —      | 0.000     |
|            |           |           | (d) land, as-is (sampled) | ≈93      | 13.8     | ≈34        | ≈185      | —      | 0.000     |
|            |           |           | (e) combo                 | 12       | 1.0      | 6          | 27        | —      | 0.000     |
| `1a407aca` | web       | 1 file(s) | full unit run             | 862      | —        | 454        | 2063      | yes    | 0.001     |
|            |           |           | (a) `vitest related`      | 18       | 9.0      | 8          | 32        | 1/1    | 0.056     |
|            |           |           | (b) oxc graph             | 18       | 8.7      | 8          | 32        | 1/1    | 0.056     |
|            |           |           | (c) runtime map           | 2        | 0.9      | 6          | 10        | 1/1    | 0.500     |
|            |           |           | (d) land, as-is (derived) | ≈862     | —        | ≈454       | ≈2063     | 1/1    | 0.001     |
|            |           |           | (e) combo                 | 2        | 0.9      | 6          | 10        | 1/1    | 0.500     |
| `60ef781e` | data file | 1 file(s) | full unit run             | 876      | —        | 328        | 1800      | yes    | 0.001     |
|            |           |           | (a) `vitest related`      | 125      | 5.7      | 111        | 625       | 1/1    | 0.008     |
|            |           |           | (b) oxc graph             | 125      | 6.1      | 111        | 625       | 1/1    | 0.008     |
|            |           |           | (c) runtime map           | 100      | 0.9      | 81         | 445       | 1/1    | 0.010     |
|            |           |           | (d) land, as-is (sampled) | ≈876     | 3.5      | ≈328       | ≈1800     | 1/1    | 0.001     |
|            |           |           | (e) combo                 | 100      | 0.9      | 81         | 445       | 1/1    | 0.010     |
| `c829a699` | config    | 1 file(s) | full unit run             | 864      | —        | 351        | 1796      | yes    | 0.001     |
|            |           |           | (a) `vitest related`      | 864      | 1.0      | 351        | 1796      | 1/1    | 0.001     |
|            |           |           | (b) oxc graph             | 1        | 7.3      | 5          | 5         | 1/1    | 1.000     |
|            |           |           | (c) runtime map           | 864      | 1.0      | 351        | 1796      | 1/1    | 0.001     |
|            |           |           | (d) land, as-is (derived) | ≈864     | —        | ≈351       | ≈1796     | 1/1    | 0.001     |
|            |           |           | (e) combo                 | 864      | 1.0      | 351        | 1796      | 1/1    | 0.001     |
| `d8e7150a` | new file  | 1 file(s) | full unit run             | 875      | —        | 440        | 2113      | yes    | 0.001     |
|            |           |           | (a) `vitest related`      | 1        | 3.2      | 5          | 5         | 1/1    | 1.000     |
|            |           |           | (b) oxc graph             | 1        | 3.3      | 5          | 5         | 1/1    | 1.000     |
|            |           |           | (c) runtime map           | 1        | 0.5      | 5          | 5         | 1/1    | 1.000     |
|            |           |           | (d) land, as-is (derived) | ≈875     | —        | ≈440       | ≈2113     | 1/1    | 0.001     |
|            |           |           | (e) combo                 | 1        | 3.3      | 5          | 5         | 1/1    | 1.000     |
| `df670b44` | package   | 0 file(s) | full unit run             | 870      | —        | 559        | 2297      | —      | 0.000     |
|            |           |           | (a) `vitest related`      | 295      | 3.6      | 223        | 921       | —      | 0.000     |
|            |           |           | (b) oxc graph             | 295      | 3.5      | 223        | 921       | —      | 0.000     |
|            |           |           | (c) runtime map           | 295      | 0.5      | 231        | 921       | —      | 0.000     |
|            |           |           | (d) land, as-is (derived) | ≈870     | —        | ≈559       | ≈2297     | —      | 0.000     |
|            |           |           | (e) combo                 | 295      | 0.5      | 231        | 921       | —      | 0.000     |
| `8c4ad3be` | package   | 1 file(s) | full unit run             | 876      | —        | 521        | 2165      | yes    | 0.001     |
|            |           |           | (a) `vitest related`      | 304      | 3.7      | 409        | 1139      | 1/1    | 0.003     |
|            |           |           | (b) oxc graph             | 304      | 4.4      | 409        | 1139      | 1/1    | 0.003     |
|            |           |           | (c) runtime map           | 301      | 0.5      | 183        | 905       | 1/1    | 0.003     |
|            |           |           | (d) land, as-is (derived) | ≈876     | —        | ≈521       | ≈2165     | 1/1    | 0.001     |
|            |           |           | (e) combo                 | 301      | 0.5      | 183        | 905       | 1/1    | 0.003     |

## What decided it

1. **The runtime map is already in Vitest.** Vitest 5.1's `experimental.recordDependencies` records, per test file, the
   modules it loaded (1.2 MB of `node_modules/.vite/vitest/<hash>/dependencies.json` for 873 files) and answers
   `--changed` from them. It is where the precision comes from: 29 files instead of 297 on the spaces fix, 2 instead
   of 18 on the web fix, 12 instead of 307 on the fleet fix, 100 instead of 125 on the data commit. Where an import
   reaches everything (the kernel, `plugin-host`, `runtime-contracts`) it picks what the static walk picks. Any run
   with the flag writes the records (one full run, here 4–9 min), so CI's full run on `main` keeps them current, and
   a test file with no record always runs.
2. **It is conservative where it should be.** `tooling/quarantine/quarantine.json` is loaded by `vitest.config.ts`, so
   the record lists it for every file and a change to it reruns all 864, which is right: that file decides which tests
   run. The static graph picked only `quarantine.test.ts`, which caught this bug and would miss the next one.
3. **The static walks are one answer.** `vitest list --changed` and module-graph picked the same files on nine of ten
   commits (one file apart on the kernel commit). Vitest's lists without running the tests, in 3–9 s.
4. **land as-is cannot carry Vitest units, and the reason is not the idea.** One unit's record holds 1 192 `file:`
   looks at test files: Vitest reads every test file's contents at start. So any changed test file (nine of these ten
   commits change one) is a changed read of every unit. Before that, three non-hermetic reads had to go: pnpm's
   `prunedAt` stamp in `node_modules/.modules.yaml` (differs between two installs of one lockfile), Vitest's results
   cache and its transformed-module cache (each run writes what the next reads). With those removed, on the one commit
   with no test change it carried 34 of 41 sampled files and reran the one that read the changed file, plus six that
   had failed on the parent (land never carries a red unit). The CLI commit's land run predates removing the three
   reads; its answer would not change, since every unit there reads the changed `errors.test.ts`.
5. **Several planted bugs were caught by nothing.** No unit test fails for the fleet drain bug (its test landed a
   commit later), the shortcut-table bug in `runtime-contracts`, a wrong line in `help-tiers.txt`, or a `LIKE` pattern
   that stops escaping `_` (the JS ranking filters the extra rows). The full run is green on all four; no selector can
   do better than the suite. The fleet and `runtime-contracts` commits stay in the tables with no ground truth; the `help-tiers.txt` and `_`
   bugs were replaced by bugs a test does catch, and all four are in [results.json](results.json).
6. **Ground truth needed single-file runs.** Under a shared load, a subset rerun is a different load: two files
   (`agent-modes.test.ts`, `w2.test.ts`) failed the full run and three batch reruns with the bug, passed two without,
   and then passed alone with the bug. Only the single-file alternation removed them.

## Reproduce

On a Linux host with Node, pnpm and `strace` (no root needed), from a worktree of `origin/main` with
`pnpm install --frozen-lockfile`, and `@astahmer/module-graph@0.14.4` installed next to the harness:

```sh
python3 bench/test-select/harness/bench.py cli kernel spaces fleet web data config newfile contracts pluginhost
python3 bench/test-select/harness/verify.py cli kernel spaces web data config newfile pluginhost
python3 bench/test-select/harness/land.py fleet data          # needs ataraxy-labs/land-action's bin/inspect
python3 bench/test-select/harness/calibrate.py web:vitest_record …   # real runs of a selection
python3 bench/test-select/harness/score.py > scores.md
```

The harness is evaluation code for this host, not product code: the paths at the top of `bench.py` name it.
