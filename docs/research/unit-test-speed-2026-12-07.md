# Unit test speed: mock some of it, or keep it real and boot less? (2026-12-07)

Owner, 2026-12-07: "maybe keep a % of real stuff that runs processes and mock the rest? I don't want tests less
reliable — council it, but I decide." Nothing is built: this note gives the numbers, the options and a recommendation;
**the owner decides**. Asked as a neutral need with our measurements (`ask-rephrased`), then a two-round council through
the official CLIs, read-only, answers verbatim below: Claude Opus 5.5 (Claude A account), GPT 6.2 Sol (Codex),
DeepSeek 4.1 Flash (OpenCode Go). Decision row (`OPEN`, owner): [plans/09-decisions.md](../../plans/09-decisions.md).

## Measured

Sources: main's per-file durations from the last full unit run (`m1-perso:~/fleet/test-map/results.json`, written by
`tooling/land-shard` after every full run, 2026-12-07 10:44) and the lander's gate records (`m1-perso:~/fleet/gates.jsonl`,
99 records, 2026-12-06 19:24 to 2026-12-07 10:30). Durations are per file while 4 to 8 workers share a host, so they are
file-seconds, not wall time. The class of a file comes from a grep of the file and of the test helpers it imports
([classify.py](unit-test-speed-2026-12-07/classify.py), `python3 classify.py <repo> <results.json>`): it is a heuristic, not a trace.

| What the file boots                                                                                        |     Files |      Tests | File-seconds | Share | Median s/file |  p90 |
| ---------------------------------------------------------------------------------------------------------- | --------: | ---------: | -----------: | ----: | ------------: | ---: |
| The whole application in-process (all built-ins, SQLite scratch home, often the real CLI entry `runCliIn`) |       503 |      1,752 |        1,334 | 58.7% |          1.23 | 5.91 |
| Child processes (jj/git, node scripts, CLI fixtures), no app boot                                          |       185 |        938 |          436 | 19.2% |          0.58 | 4.36 |
| Pure logic (a few build-heavy files dominate: `styles`, `scenes-production`, `bundle-budget`)              |       680 |      3,277 |          278 | 12.2% |          0.01 | 0.52 |
| A bare kernel with a few plugins (`makeKernel`)                                                            |       343 |      1,688 |          149 |  6.6% |          0.23 | 1.11 |
| Local HTTP, UI scenes, SQLite only                                                                         |       317 |      1,918 |           75 |  3.4% |             — |    — |
| **Total**                                                                                                  | **2,028** | **~9,573** |    **2,274** |       |               |      |

1. Half of all file-seconds sit in the slowest **80 files (3.9%)**; the slowest is 75 s
   (`docs/test/catalog-projection.test.ts`), then 57 s (`apps/cli/test/setup.test.ts`), and most of the top 25 are
   `apps/cli/test/*` files that drive the real CLI in-process several times.
2. Gate wall time: a full unit run took a median **274 s** (69 runs, max 1,483 s), a selected run a median **186 s**
   (30 runs); the median gate is 311 s full and 191 s selected, against the owner's 180 s.
3. Shards are already weighted by each file's last duration and by host capacity (`tooling/land-shard`), yet the
   10:10 run's shards ended at 211 s (m1, 1,117 files), 181 s (emi) and 100 s (cachyos): about 70 s of tail is lost to
   scheduling, not booting (2,274 file-s over 16 workers is ~142 s ideal).
4. Mocking is not where the time is. Child processes are 19% of the time. The in-process application boot is 59%,
   and a boot is real code a mock would not replace: it is a fixture cost.

## References (sources recalled, not re-fetched today)

| Method                                                                              | Who does it well                                                                              | Fit here                                                               |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Verified fakes: one contract suite run against the fake and the real implementation | Google Testing Blog "Testing on the Toilet: fake your way to fast tests"; Pact contract tests | yes, only at the process boundary (jj/git runner)                      |
| Build a layer once per file, swap test services by injection                        | `@effect/vitest` `layer(...)`, Effect `TestClock`                                             | yes: share one boot per file, fresh writable state per test            |
| Seed once, clone per test                                                           | Rails transactional fixtures, Django `TestCase`, Postgres template databases                  | yes: a migrated template home copied per test                          |
| Queue mode across hosts (work stealing) instead of fixed shards                     | Knapsack Pro Queue Mode, CircleCI test splitting                                              | yes: it cuts the ~70 s tail                                            |
| Test impact selection                                                               | Bazel, Nx affected, Meta predictive test selection                                            | already have it (`checks.select`); seats advise not to lean on it more |

## Council

Rounds: 2

| Seat               | Round 1  | Round 2 (our default) |
| ------------------ | -------- | --------------------- |
| Claude Opus 5.5    | no score | 7/10                  |
| GPT 6.2 Sol        | no score | 8/10                  |
| DeepSeek 4.1 Flash | no score | 8/10                  |

All three seats: no blanket "percentage mocked"; mocks stay banned; a fake is fine only at a process or network
boundary, and only with a contract suite that runs the same cases against the real binaries.

## Options for the owner (ranked by the merged council; time is file-seconds unless said)

| #   | Option                                                                                                                                                    | Saves                       | Reliability risk                               | Effort |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------- | ------ |
| 1   | **Fix the scheduling tail**: one shared queue across hosts (work stealing), longest files first, median of the last N runs as weight                      | up to ~70 s **wall**        | none                                           | low    |
| 2   | **Split the long poles**: every file over ~40 s (75 s, 57 s, 51 s, 48 s, 40 s …) by behaviour, after timing collection, boot, body and teardown           | sets the floor of wall time | none                                           | low    |
| 3   | **Boot once per file** for the slowest 80 (most drive `runCliIn` several times), with fresh writable state per test, `sequence.shuffle` to expose leaks   | a large part of the 1,334 s | low (state leaks if no reset)                  | medium |
| 4   | **Narrow boots**: a test about one plugin boots the kernel with that plugin and its real dependencies; keep one full-app smoke test per plugin for wiring | part of the 1,334 s         | low-medium (wiring faults need the smoke lane) | medium |
| 5   | **Template home** per worker: migrated SQLite and config built once, checkpointed, copied per test, keyed by a hash of the migrations                     | part of the 1,334 s         | low (keep migrate-from-old tests)              | medium |
| 6   | **Contract-checked fake process runner** for jj/git-heavy tests; a small real-binary contract suite in every gate, the full spawn suite after merge       | ~200 of the 436 s           | medium                                         | high   |

Proof the change did not lower reliability (seats' merged metric): shadow the old and the new gate on the same revisions
and require zero regressions that only the old gate caught; replay historical regressions plus a rotating set of
seeded faults (wiring, migration, subprocess); watch escaped reds and the flake rate on main for longer than 4 weeks
(rare events); measure the gate's p95 against 180 s at fixed host capacity.

## Recommendation (the owner decides)

Keep "no mocks". Do 1 and 2 first: they cost nothing in reliability and attack wall time directly. Then do 3 and 5 on
the slowest 80 files, which hold half the time. Do 4 with a full-app smoke lane. Do 6 only if the gate is still over
180 s after that. Dropped by the seats in round 2: Stryker mutation testing (too slow on 10k tests), more test impact
selection (plugins loaded at run time make misses hard to see), and a V8 startup snapshot (high risk).

## Round 1 prompt (neutral, no word of our design)

```text
Answer from knowledge only; do not run commands or edit files. Keep the answer under 450 words, numbered. Mark anything you are unsure of as (unsure).

Product need. A TypeScript monorepo (Effect library, Vitest) with ~2000 unit test files and ~10k tests. House rule so far: "test the real implementation, no mocks". Measured on main today (per-file durations summed, 4-8 workers per host, 2-3 hosts): 2274 file-seconds in total; the gate's unit step takes 3.5-4.5 min of wall time and the owner's budget for a landing's checks is 3 min. By what each file boots (heuristic classification of the file and its test helpers):
- boots the whole application in-process (all built-in plugins, SQLite on a scratch home, often the real CLI entry): 503 files, 58.7% of time, median 1.2 s/file, p90 5.9 s;
- spawns child processes (git/jj, node scripts, external CLIs): 185 files, 19.2%, median 0.6 s, p90 4.4 s;
- pure logic: 680 files, 12.2% (a handful of build-heavy files dominate);
- a bare in-memory kernel with a few plugins: 343 files, 6.6%, median 0.2 s;
- UI scene tests, sqlite-only, local HTTP: ~3.4% together.
Half of all time sits in the slowest 80 files (3.9%).

The owner: "maybe keep a percentage of real stuff that runs processes and mock the rest? I don't want tests less reliable." He decides; you advise.

Questions:
1. Which projects or methods handle this best (e.g. verified fakes / contract tests that run the same suite against the fake and the real thing, in-memory layers via dependency injection, shared booted fixture per file or per worker, test impact analysis, snapshotting a booted state)? What to copy from each.
2. Rank 4-6 concrete options by (time saved, reliability risk, effort), using the numbers above.
3. Where is mocking clearly wrong here, and where is a fake clearly fine?
4. Your recommendation, and the metric that would prove it did not lower reliability.
5. One idea we would not think of.
```

### Round 1 — Claude Opus 5.5 (Claude A account)

OUGABOUGA. You not need many mocks. Most time go to booting app again and again, and to bad split of slow files across hosts. Fix those first.

##### SHOWCASE

**A. Who does this well, what to copy**

1. Effect / `@effect/vitest`: `layer(...)` builds a Layer once per `describe` block, and test services (TestClock and others) swap in by dependency injection. Copy: share one booted app Layer per file.
2. Rails transactional fixtures, Django `TestCase`, Postgres template databases: set up the database once, roll back or clone it for each test. Copy: run migrations and seed one time, save the result as a template SQLite file, then give each test a copy (on macOS, `cp -c` makes a cheap APFS clone).
3. Google's "fakes over mocks" practice and Pact contract tests: one shared suite runs against both the fake and the real thing. Copy: same idea for the git/jj command layer.
4. Nx/Turborepo "affected", Bazel, Meta predictive test selection: only run tests the change can reach. Copy: build the module graph, and still run the full suite on main.
5. Knapsack Pro / CircleCI test splitting: split files across hosts by past run time, not by file count. Vitest `--shard` splits by file count (unsure if newer versions use durations).

**B. Options ranked**

| #   | Option                                                                                              | Saves                       | Risk                                           | Effort |
| --- | --------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------- | ------ |
| 1   | Split by past run time + break up the slowest 80 files (half of all time)                           | ~30-60 s wall               | none                                           | low    |
| 2   | Move app-boot tests that only need a few plugins to the in-memory kernel (real code, fewer plugins) | ~300-500 file-s             | low                                            | medium |
| 3   | Booted snapshot per worker: template home + cloned SQLite per file                                  | ~500-700 file-s of the 1335 | low-medium (state leaking between tests)       | medium |
| 4   | Fake process runner with a contract suite against real git/jj                                       | ~250-350 of 437 file-s      | medium                                         | medium |
| 5   | Test impact analysis at landing, full run after merge                                               | big on average              | medium (plugins loaded at run time are missed) | medium |
| 6   | Build artifacts once for the build-heavy pure tests                                                 | ~100 file-s                 | none                                           | low    |

Rough math: 2274 file-s over ~20 workers is about 114 s, near 2 min. So today's 4 min is mostly bad balance plus boot cost. Options 1 + 2 + 3 likely reach under 3 min with zero mocks (unsure, depends on the longest single file).

**C. Mock or fake**

1. Mocking is wrong for: parsing git/jj output, SQLite queries and migrations, plugin wiring, CLI argument parsing, and anything where the real thing's behavior is the subject of the test.
2. A fake is fine for: time (TestClock), external network, a test about orchestration (retry, ordering, error mapping) that spawns git, and the plugin registry when only one plugin is under test.
3. Every fake needs its contract suite to pass against the real thing too. A fake with no contract suite counts as a mock.

**D. Recommendation and proof metric**

1. Do 1 → 2 → 3 first. These keep real code everywhere. Add option 4 only if still over budget. Keep a real lane for spawn and full-boot tests: about 10% of them, run in full after merge and nightly.
2. Proof metric: mutation score (Stryker) on the touched modules, measured before and after. It must not drop. Also track bugs escaping to main and flake rate over 4 weeks. For fakes, the contract suite must pass against the real thing on every run.

**E. Idea you might not think of**

1. Treat test boot time as a product benchmark. A full-app boot at 1.2 s is slow for users too. Lazy plugin init or a cached registry speeds up the CLI and cuts the 58.7% at once. Track boot p90 as a CI budget.

##### FEEDBACK NEEDED

1. What is the longest single file? If it is over about 60 s, it sets the minimum wall time and splitting it comes first.
2. Does booting the app create process-wide singletons? If yes, option 3 needs a fresh worker per file.

### Round 1 — GPT 6.2 Sol (Codex)

OUGABOUGA

**SHOWCASE**

1. **Patterns to copy.** Google’s fake guidance runs the same contract suite against the fake and the real implementation, including failure cases. Effect Layers let production plugins run in a small kernel with real in-memory SQLite. Django’s `TestCase` shares fixture setup and rolls back per test. Bazel reuses test results when declared inputs match.

2. **Ranked by savings, reliability risk, and effort.** The unit step alone needs a 14–33% wall-time cut. Halving the slowest 80 saves about 569 file-seconds, or 25% of total work. Wall-time savings are (unsure) until measured. The scenarios below overlap.

   1. **Balance shards by historical duration, longest files first.** Saves avoidable idle time at the end of the run (unsure how much). Low risk, low effort.
   2. **Run behavior tests with smaller production layer stacks.** Halving the 1,335 file-seconds in whole-app tests would save about 667. Medium risk, medium effort.
   3. **Share setup per file.** Reuse immutable fixtures per worker and clone a clean, migrated SQLite template into fresh test state. Savings come from the same 1,335 file-seconds. Setup’s share is (unsure). Medium risk, medium effort.
   4. **Deduplicate identical fixture builds.** A handful of build-heavy files dominate the 277 file-seconds in pure tests. Reuse potential is (unsure). Low risk with complete cache keys, medium effort.
   5. **Use a contract-checked fake behind a narrow VCS interface.** Halving the 437 file-seconds in process-heavy tests would save about 218. Medium risk, high effort.
   6. **Select tests by dependency impact.** Potentially suite-wide savings (unsure). High risk, high effort. Run the full suite when plugin, fixture, or configuration dependencies are uncertain.

3. **Choose real coverage by failure mode.** Mocking plugin discovery, SQLite migrations or locking, Git/jj semantics, or process cancellation defeats tests of those behaviors. A fake clock or a fake returning typed VCS outcomes is fine for testing business decisions that consume those inputs.

4. **Recommendation.** Rebalance shards, measure setup time in the slowest 80, then narrow the layers in the most expensive behavior tests. Keep each distinct integration failure mode covered in the landing gate. Shadow both gates on the same revisions. Require zero reproducible regressions caught only by the old gate and preserve detection of each seeded wiring, database, and subprocess fault it caught. Measure the full landing gate against 180 seconds at fixed capacity.

5. **One extra idea.** Give the production process runner a tiny real child executable that floods stderr, hangs, or exits with a chosen status. That exercises OS pipes, backpressure, and cleanup with controlled timing.

### Round 1 — DeepSeek 4.1 Flash (OpenCode Go)

1. Copy: Effect Layer/Context test layers and TestClock/TestRandom for DI; Pact-style or shared contract suites (“verified fakes”) run same cases against fake and real; Playwright/Vitest worker fixtures/globalSetup for one boot per worker plus reset; Nx affected/Jest TIA/Bazel for impacted-only; Vitest sharding/duration balancing; V8 startup snapshot/SQLite template for boot reuse (unsure exact fit for your app).

2. Ranked:
3. Duration-aware sharding/work stealing: save ~20–35% wall on the tail; risk low; effort low.
4. Per-worker booted app fixture + reset: save ~15–30% file-seconds; risk medium; effort medium-high. Target 503 app-boot files.
5. Verified fake process runner for most spawn tests, with a real-spawn contract subset: save ~10–16%; risk low-medium; effort medium. Target 185 files/19.2%.
6. Contract-tested in-memory Effect layers for HTTP/fs/external CLIs; keep real or in-memory SQLite, not object mocks: save ~5–10%; risk medium; effort medium.
7. TIA affected-only on landing, full suite nightly/main: variable but likely enough for 3 min; risk low if dependency graph is accurate; effort medium.
8. V8 boot snapshot: potentially high save; risk high; effort high; defer.

9. Mocking is clearly wrong for the unit under test, Effect runtime/services/scheduling/concurrency/error channels/finalizers, SQL/migrations/transaction semantics, CLI parsing/exit codes, and resource cleanup. Fakes are fine at true boundaries: child-process spawner, git/jj/external CLIs, network/local HTTP, clock/random, filesystem. Keep real app wiring and real SQLite; fake only edges.

10. Recommendation: no blanket “percentage real.” Adopt 2+3+1+5: keep real app/domain, replace process/network boundaries with verified fakes, share boot per worker, shard by history, affected-only PR plus full nightly. Metric: shared contract suite must pass 100% fake-vs-real; mutation/injected-fault detection unchanged; flake and escaped-regression rates not worse; wall ≤3 min.

11. Idea: contract-digest canary—hash real CLI/HTTP behavior, and automatically invalidate/re-run fake contract tests when the digest changes, preventing silent fake drift.

## Round 2 prompt (our default; each seat also got its own round-1 answer)

```text
OUR DEFAULT (topic: unit test speed; the owner decides, this is the advice). Extra fact: shards are ALREADY weighted by each file's last duration across 3 hosts (16 workers); the shards still end at 100 s / 181 s / 211 s, and the slowest single file takes 75 s.
1. No blanket "percentage mocked". Mocks stay banned; contract-checked fakes are allowed only at process boundaries.
2. First the slowest 80 files (half the time): split the >30 s files, and boot the application once per file (a shared layer per describe) instead of once per test.
3. Narrow boots: a test that exercises one plugin boots the in-memory kernel with that plugin and its real dependencies, not the whole application.
4. A template scratch home (migrated SQLite, seeded config) built once per worker and copied per test.
5. Only then a fake process runner for jj/git-heavy tests, with one contract suite run against the real binaries in every gate, keeping a "real lane" of the existing spawn tests.
6. Proof metric: a fixed set of seeded faults (wiring, migration, subprocess) must still be caught; escaped reds on main and the flake rate over 4 weeks must not rise; wall time of the gate against 180 s.

Answer: 1. What would you change in our default (ranked)? 2. What in your own round-1 answer do you now drop, and why? 3. Anything in our default that is wrong or risky? 4. Score our default /10.
```

### Round 2 — Claude Opus 5.5 (Claude A account)

OUGABOUGA. The shard numbers change the diagnosis. 2274 file-s over 16 workers is about 142 s of ideal wall time, but the slowest shard takes 211 s. So about 70 s is lost to scheduling, not to booting. Your default does not address that.

##### SHOWCASE

**A. What I would change, ranked**

1. Add this first: fix how work is spread across hosts.
   1. Weight each shard by its host's worker count. Hosts run 4-8 workers, so equal file-seconds per host are not equal wall time.
   2. Use the median of the last N runs, not the last run alone.
   3. Start the longest files first inside each worker.
   4. Better still, use one shared queue across hosts (like Knapsack Pro's Queue Mode) instead of fixed shards.
   5. This could cut up to about 70 s with no reliability risk.
2. Split every file over about 40 s, starting with the 75 s one. No single file should set the minimum wall time.
3. Item 2 (one boot per file): give each test a fresh copy of the item 4 template home inside the shared boot. Run Vitest with `sequence.shuffle` so tests that depend on order fail loudly.
4. Item 3 (narrow boots): keep one full-application boot smoke test per plugin, so wiring faults still have a real catcher.
5. Item 5 (fake process runner): build the fake's fixtures from recordings of the real binaries, made by the contract suite. Pin the git/jj versions.
6. Item 6 (metric): measure gate wall time as p95 over many runs, not one run. Rotate the seeded faults from time to time.

**B. What I drop from round 1**

1. "Split by run time." You already do that, so file count is not the cause.
2. Stryker mutation score. Too slow on 10k tests; your seeded faults do the same job more cheaply.
3. Test impact analysis at landing. It would miss plugins loaded at run time, and the budget is reachable without it.
4. `cp -c` APFS clones. Keep only if the CI hosts run macOS.

**C. Wrong or risky in your default**

1. One boot per file with no per-test reset: state leaks between tests, and you get flakes that depend on test order.
2. The template home goes stale. Rebuild it whenever the migrations or seed data change (key it on a hash of them).
3. A fixed set of seeded faults turns into a test you can study for. The suite can be tuned to catch those faults and still miss new ones.
4. Four weeks is too short to see a change in escaped reds, which are rare. Set an explicit threshold.
5. The contract suite in every gate adds real process spawns. Budget for its time.

**D. Score**
Score: 7/10. The direction is right and keeping mocks banned is right, but the default misses the biggest cheap win: the scheduling tail.

##### FEEDBACK NEEDED

1. Do all three hosts have the same speed and the same worker count? If not, A1 is the fix.

### Round 2 — GPT 6.2 Sol (Codex)

OUGABOUGA

**SHOWCASE**

1. **Changes, ranked**

   1. Replace the 30 s split rule with a critical-path check. The 211 s shard needs at least 31 s off the unit step alone. Locate the 75 s file on the worker timeline and separate collection, boot, test body, and teardown. Split independent cases when the parallelism pays for repeated setup.
   2. Narrow boots before sharing a live app. Use the real plugin and its dependencies. Keep whole-app tests for discovery, cross-plugin wiring, and CLI startup. Share immutable setup or services with a verified reset. Shuffle and repeat tests to expose state leaks.
   3. Strengthen the proof. Shadow both gates on the same revisions and replay historical regressions alongside seeded faults. Require zero confirmed misses where the old gate catches a regression. Measure p95 for the full landing gate against 180 s at the same host and worker capacity. Keep four-week flake and escape rates as monitoring. Rare regressions can take longer to surface.

2. **What I’d drop from round 1.** Drop duration weighting as a first move. You already have it. Compare predicted loads with actual worker timelines before changing the scheduler. Defer test impact selection because implicit plugin and fixture dependencies make omissions difficult to detect.

3. **Risks in the default.** A shared layer can retain mutable state and background fibers across tests. Give each test fresh writable state and scoped cleanup. Checkpoint and close SQLite before copying the template into unique homes. Keep migration tests starting from old schemas. Fake typed VCS outcomes at the adapter boundary. Run the same contract against the fake and production adapter with real binaries, and keep real process tests for pipes, cancellation, and cleanup. Allow Effect’s test clock as an explicit exception to the process-only rule.

4. **Score: 8/10**

### Round 2 — DeepSeek 4.1 Flash (OpenCode Go)

1. Ranked changes to your default:
   1. Attack the 75 s file first: split it and any >30 s files by behavior, keeping a shared per-file fixture. With shards at 100/181/211 s, the residual gate is a long-pole problem, not an average-duration problem.
   2. Make boot sharing stricter: one real app boot per file/worker fixture with explicit reset/finalizers, not merely “per describe”; otherwise state leakage creates false failures and undermines the no-mocks rule.
   3. Keep a small full-app smoke/contract lane after narrow boots. Narrow in-memory kernels are right for most tests, but a few tests must exercise full plugin wiring/migrations/CLI exit behavior.
   4. Template scratch home: copy-on-write, checksum/version it, and invalidate on migrations/config changes; add explicit migration-from-empty tests so the template cannot hide schema drift.
   5. Fake process runner only after 1–4. Run a representative real-binary contract suite in the gate; move the full existing spawn suite to nightly/merge queue.

2. Drop from my round-1: duration-aware sharding/work stealing as a primary fix—your shards are already duration-weighted and still imbalanced, so the actionable item is splitting/isolating the long pole. Drop V8 snapshot as premature/high-risk. Keep TIA only as an optional scheduling supplement, not the main reliability-speed trade.

3. Risky in your default: “real binaries in every gate” may recreate the 19.2% process time and flake surface; constrain it to a small contract suite in-gate. Per-file shared boots and copied SQLite templates can mask cross-test state and migration issues without reset/checksum coverage. Narrow boots can miss wiring/plugin interaction; require the full-app smoke suite.

4. Score: 8/10
