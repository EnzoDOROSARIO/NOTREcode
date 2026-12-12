# How does a landing get from 6–20 minutes to 3–6 minutes? (2026-12-08)

The owner (2026-12-08): "a landing (a batch of 4) must take 3–6 minutes at most; we don't need to run all these tests
every time". AGENTS.md Toolchain 11 already says a landing's checks take at most 3 minutes. This note measures where
the gate's time goes, says what the Ataraxy Labs tools (weave, land) do and what we take from them, compares the usual
ways teams make a merge queue fast, and ranks the changes that reach the target.

## 1. Measured: the gate today

Source: the 56 `GATE_RECORD` lines of `notrecode-threads/land-queue.log` from 2026-12-08 00:45 to 12:48 (lander m1 and
cachyos), parsed by `.tmp/gate-stats.mjs` (kept in the helper workspace). Every step runs at once; the gate's wall time
is the slowest step plus triage.

| Step      | all gates p50 / p90 / max (s) | landed p50 / p90 (s) | Target (s)                                   | Why it can reach it                                                |
| --------- | ----------------------------- | -------------------- | -------------------------------------------- | ------------------------------------------------------------------ |
| install   | 1 / 4 / 10                    | 1 / 3                | ≤ 5                                          | already there                                                      |
| typecheck | 67 / 194 / 343                | 44 / 100             | ≤ 60                                         | signed cache hits; p90 is load from the test step on the same host |
| lint      | 76 / 202 / 255                | 49 / 195             | ≤ 60                                         | same                                                               |
| fmt       | 4 / 11 / 27                   | 3 / 9                | ≤ 10                                         | already there                                                      |
| regen     | 69 / 207 / 396                | 33 / 128             | ≤ 60                                         | cache hits; p90 is load                                            |
| map       | 17 / 73 / 154                 | 12 / 31              | ≤ 30                                         | load                                                               |
| features  | 6 / 18 / 50                   | 6 / 15               | ≤ 15                                         | already there                                                      |
| **tests** | **418 / 654 / 905**           | **380 / 608**        | **≤ 150**                                    | §3: budget the selection, long poles out                           |
| system    | 78 / 212 / 414                | 63 / 189             | ≤ 90                                         | bundle smoke only; load                                            |
| **gate**  | **473 / 781 / 1286**          | **426 / 681**        | **≤ 180** (one line), **≤ 360** (batch of 4) |                                                                    |

1. 30 of 56 gates refused (54 %): tests 12, lint 7, regen 4, map 3, fmt 3, typecheck 1. 25,589 gate-seconds in 12 h,
   16,055 of them on lines that did not land.
2. The **unit test step is the whole wall time**. Selections: p50 775 files, p90 2,072; 33 of 47 selections had ≥ 500
   files. Cache hits were 0 in 46 of 56 gates (the per-file cache went live at ~10:00; since then 34–279 hits).
3. Triage adds minutes after the run: the newest FULL gate on cachyos (l-r78-paths, 12:12) ran the whole project on
   cachyos alone in 17 m 31 s (emi unreachable), then `known_reds` reinstalled and reran 30 files on main (4 min), then
   rerun-alone (6 min).
4. The whole unit project is 2,067 files and 3,753 recorded single-worker seconds (main-check's `results.json`,
   12b1746c). The 10 slowest files are 776 s of it; **`docs/test/catalog-projection.test.ts` alone is 296 s** (two full
   `astro build`s of 180 pages), then `project-checks/test/test-select.test.ts` 93 s, `apps/web/test/thread-holds.browser`
   64 s, `ci-circleci/test/unit-selection` 62 s, `docs/test/serve-opener` 54 s. No gate that selects one of them can be
   faster than it.

### Why the selections are huge

Replaying the last 31 pushed landings through the shipped selector against main-check's record
(`.tmp/decompose.ts`, same `TestSelectCore.answer`), and single paths (`.tmp/perpath.ts`):

| One modified path                                                  | Files | Recorded s | Rule that fans out                                        |
| ------------------------------------------------------------------ | ----: | ---------: | --------------------------------------------------------- |
| `packages/kernel/src/index.ts`                                     | 1,668 |      3,197 | import record (every runtime test loads the kernel)       |
| `plugins/threads/src/replay-index.ts`                              |   724 |      2,490 | import record                                             |
| `apps/web/DESIGN.md`, any `SKILL.md`                               |   623 |      2,881 | **path-readers**: the generic `.md` mark                  |
| `A plugins/memory/src/new-thing.ts`                                |   598 |      2,401 | folder-loaders                                            |
| `packages/design/src/preset.ts`                                    |   410 |        326 | import record                                             |
| `plugins/memory/src/index.ts`                                      |   369 |      1,697 | import record                                             |
| `plans/31-deferred.md`                                             |    81 |        444 | path-readers (plans mark; pulls test-select.test.ts 93 s) |
| `tooling/land-queue/land-git.sh`                                   |    46 |        182 | tree guards only                                          |
| `packages/host/src/index.ts`, `tooling/quarantine/quarantine.json` | 2,067 |      3,753 | FULL: a unit-project config input                         |

1. **The record says "loaded", not "affected".** 863 repository modules are each loaded by ≥ 500 unit files: a test
   that boots the runtime loads every built-in plugin (`packages/runtime/src/members-builtin.ts`, 553 loaders), so an
   edit to almost any plugin selects every runtime test. Lines carry 40–78 changed paths over 5–20 packages, so their
   union is 700–2,000 files.
2. **The generic Markdown mark matches a module 312 tests load.** Any `.md` outside `plans/` and `docs/research/` is
   marked `\.md\b` + `import.meta`/`process.cwd()`. `plugins/plugin-manager/src/whats-new.ts` lists
   `docs/catalog/changes/*.md` and is loaded by every runtime test, so editing `apps/web/DESIGN.md` or a skill selects
   623 files, `catalog-projection` (296 s) among them. The rule was 63 files on 2026-12-07; the runtime grew around it.
3. Folder-loaders: a new module selects every loader of any module in its folder, the same runtime fan-out.
4. The import rule is right as a safety net and wrong as a gate: it is what the full post-push run is for.

## 2. Ataraxy Labs: what weave and land are

Read on 2026-12-08: [weave README](https://raw.githubusercontent.com/Ataraxy-Labs/weave/main/README.md),
[land-sdk README](https://raw.githubusercontent.com/Ataraxy-Labs/land-sdk/main/README.md),
[land llms.txt](https://docs.useland.dev/llms.txt), [land SKILL.md](https://useland.dev/SKILL.md),
[Palani on X](https://x.com/Palanikannan_M/status/2130210866603954558) ("tests locally → CI on the PR → merges → CI
again on main: four full runs for a 3 line change"). docs.useland.dev/agents and useland.dev/how-it-works render
client-side and returned no text.

1. **weave** (MIT/Apache-2.0, Rust, tree-sitter): an **entity-level three-way merge driver** for git and jj
   (`[merge-tools.weave]`, `jj resolve --tool weave`). It merges functions, classes and JSON/YAML/TOML keys instead of
   lines: two branches adding different functions to one file merge cleanly. Same-entity edits still conflict, with the
   entity named. `weave land` merges, gates each file PROVEN / VERIFIED / REFUSED, runs `--verify-cmd`, publishes
   fast-forward only. Measured by them: 344 wins / 86 regressions on 4,971 real file merges; TypeScript 15 / 15. Not a
   test selector, not a queue.
2. **land** (hosted SaaS, closed CLI; the SDKs are thin MIT wrappers over `land … --json`): a **merge-and-CI service for
   agents**. `land merge <branch>... --onto main` merges several branches together (weave for function-level merges),
   runs `.land/tests` on disposable Linux microVMs, and **skips every test unit whose recorded read set is unchanged**:
   it traces each unit's file reads with kernel eBPF. Tests split per `{file}`/`{dir}`; `setup.sh` is cached by
   lockfile. Verdict JSON: `landed`, `refused[]` with `failing`, `hitBy`, `repro`; `flaky` is reported, never hidden; a
   signed attestation; `land advise` names "which shared files trigger the most reruns"; `--fresh` is the nightly
   unskipped run. Linux only, network off by default, pay per vCPU-minute.

| Item                                          | Verdict             | Why                                                                                                                                                                                                                                                                                                                                                            | Where it lands                 |
| --------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Read-set skipping (eBPF)                      | **adapt (have it)** | Our per-file result cache keys a file by its recorded imports + traced reads (`tooling/cache`, live since ~10:00), the same idea in-process. eBPF would also see child processes; Linux-only and root, so not on the Mac lander.                                                                                                                               | the per-file cache             |
| `land advise` (which shared files rerun most) | **adopt**           | §1 is that report by hand; make it a command over `reads.json`/`dependencies.json`.                                                                                                                                                                                                                                                                            | `test-select --advise` (later) |
| One merge of N branches, gated together       | have it             | land-git.sh batches.                                                                                                                                                                                                                                                                                                                                           | —                              |
| `fresh` nightly full run                      | have it             | main-check runs the full project after every push.                                                                                                                                                                                                                                                                                                             | —                              |
| Verdict carries culprit + repro command       | **adapt**           | Our VERDICT names the first new red; add the one-line repro.                                                                                                                                                                                                                                                                                                   | land-git.sh (later)            |
| weave entity merge for code conflicts         | **adapt, trial**    | 3 of today's 56 gates stopped at CONFLICTS (serve, no-node-imports); entity merge would have merged two of them if the edits were in different functions. Rust binary: needs a prebuilt (Homebrew/nix) on each lander, then `classify.sh` adds a `weave` class tried before refusing. TypeScript regressions 15/15 in their benchmark: keep the gate after it. | land-git.sh `stage` (later)    |
| Hosted land itself                            | **reject**          | SaaS, Linux only, pays per minute, our tests need the Mac lander for TUI frames, and the owner runs a self-hosted fleet.                                                                                                                                                                                                                                       | —                              |

## 3. Replicate-best: how other queues stay fast

_(recall)_ marks what was not re-read today.

| Practice                            | Best at it                                                            | What they do                                                                                                                 | Our verdict                                      |
| ----------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Batched queue with bisection        | bors-ng, GitHub merge queue, Mergify, Trunk, Aviator _(recall)_       | Test N PRs merged together; on red, bisect; queue depth and batch size are settings.                                         | have it (batch + bisect)                         |
| Speculative / optimistic queue      | Uber SubmitQueue, Aviator, Trunk "optimistic merge" _(recall)_        | Gate batch k+1 on top of batch k before k finishes.                                                                          | later: needs two idle landers                    |
| Affected-only                       | Nx `affected`, Turborepo `--filter=...[base]` _(recall)_              | Project graph from package.json deps: changed packages and their dependents. Coarse, but per package, not per loaded module. | **adopt as a tier**: same-package tests first    |
| Remote result cache                 | Bazel/Buck remote cache, Nx Cloud, Turborepo remote cache _(recall)_  | Content-hash every input; a hit is a pass.                                                                                   | have it (signed R2 cache, per-file test cache)   |
| Test impact analysis                | Launchable, Datadog ITR, Bazel `rdeps` _(recall)_                     | Coverage or history per test; pick tests that touched the changed lines.                                                     | the record is ours; coverage later               |
| Predictive selection under a budget | Meta PTS, Google TAP presubmit _(recall)_                             | Rank tests by failure probability, run until a time budget, run everything post-submit, auto-revert/blame on red.            | **adopt**: budgeted gate + full run after push   |
| Changed / related                   | Vitest `--changed`, `vitest related` _(recall)_                       | Import-graph closure of changed files.                                                                                       | it is our import rule; too broad here            |
| Incremental typecheck               | `tsc --build` + `.tsbuildinfo`, tsgo (TypeScript 7 native) _(recall)_ | Rebuild only changed projects; tsgo ~10× faster.                                                                             | have it (tsrs over reachable packages, cached)   |
| Sharding by duration                | Vitest `--shard`, Knapsack, CircleCI timings _(recall)_               | Split by recorded time so shards finish together.                                                                            | have it (shard-unit.sh); a 296 s file defeats it |

### Neutral seats (`ask-rephrased`, round 1, verbatim in `.tmp/seat-*.md` of the helper workspace)

Two DeepSeek 4.1 Flash seats (mathias, alex) got the need without our design. Both said, independently:

1. "The run-time _loaded_ module graph is the wrong signal" (alex) / "it says loaded, not affected" (mathias).
2. **No gate test over 90 s**; over 120 s moves after the merge or is split.
3. **Budget the selection**: 900–1,200 single-worker seconds (mathias), ≤ 1,500 core-seconds and 180 s wall (alex).
4. Tiers: global smoke 20–50 tests + every test of the changed package + one-hop dependents ranked by risk; the full
   suite after the push; auto-revert or fix a red main within 30–60 min.
5. Ideas: lazy-boot only the plugins a test declares, so the record becomes honest (mathias); a 2 % random audit of
   unselected tests each gate to detect selector drift (alex).

## 4. The plan, ranked by seconds saved per hour of work

| #   | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Cost today                                 | After                          | Effort            | Status                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------ | ----------------- | --------------------------------------------------- |
| 1   | **Budgeted gate selection**: the selector fills a recorded-seconds budget (default 900 s ≈ 75–130 s wall on the lander) in tier order — changed test files, tree guards, same-package tests, files whose own source imports a changed module, then the rest shortest first — and lists the rest as `deferred`; files over 60 s recorded are deferred unless the line touched them. main-check's post-push full run covers `deferred`; the verdict prints the count. | tests p50 418 s                            | ≤ 150 s                        | 2–3 h             | Phase 2                                             |
| 2   | **Generic `.md` mark needs a folder**: a note outside plans/research is read by a module that spells one of its folders, not by any module that spells `.md`.                                                                                                                                                                                                                                                                                                       | 623 files for any README/SKILL/DESIGN edit | measured in the commit         | 1 h               | Phase 2                                             |
| 3   | **Long poles out of the unit project**: `catalog-projection` (296 s) builds the site twice; move its two build cases to the system project or main-check only.                                                                                                                                                                                                                                                                                                      | floor 296 s                                | floor ≤ 60 s                   | 1 h               | covered by #1's per-file cap now; proper move later |
| 4   | Triage from main-check, not a reinstall: `known_reds` reruns files on main with a fresh `pnpm install` (4 min seen); read main-check's results for the tip instead.                                                                                                                                                                                                                                                                                                 | 0–6 min                                    | ≤ 30 s                         | 2 h               | later                                               |
| 5   | Full-project refusals for config inputs (`packages/host/src/index.ts`, `quarantine.json`) go through #1's budget too.                                                                                                                                                                                                                                                                                                                                               | 8 of 56 gates FULL                         | ≤ 150 s                        | 1 h               | after #1 proves itself                              |
| 6   | Static checks off the test host's cores: p90 typecheck/lint/regen 194–207 s is contention with the test run. Run them on the other lander or with `nice`.                                                                                                                                                                                                                                                                                                           | p90 200 s                                  | p90 ≤ 90 s                     | 1 h               | after #1                                            |
| 7   | weave as a conflict class in `stage`, trial behind a flag.                                                                                                                                                                                                                                                                                                                                                                                                          | 3 CONFLICTS / 12 h                         | fewer                          | 2 h + nix package | later                                               |
| 8   | `test-select --advise`: top shared files by rerun cost (land's `advise`), and lazy plugin boot in runtime tests so the record stops saying "loaded everything".                                                                                                                                                                                                                                                                                                     | —                                          | shrinks the import rule itself | days              | later                                               |
| 9   | 2 % random audit of deferred files per gate (seat idea).                                                                                                                                                                                                                                                                                                                                                                                                            | —                                          | detects selector drift         | 1 h               | after #1                                            |

A batch of 4: one gate, union of four selections, then one budget, so the test step stays ≤ 150 s whatever the batch
size; with the static steps at their landed p50 (≤ 76 s in parallel) and triage ≤ 60 s, the batch lands in ≤ 4–5 min.
The price is that a test the gate deferred can go red on main; main-check names it within ~15 min and Toolchain 9 makes
it a same-day fix. Measure that rate for a week (deferred files that went red / landings) before tightening further.

## 5. Phase 2 measurements

Replay of the 29 pushed landings from 2026-12-07 20:00 to 2026-12-08 11:12 through the shipped selector and
`budgeted` (900 s budget, 90 s cap), against main-check's record of 12b1746c (`.tmp/decompose.ts`):

| Over the 26 selected landings |       p50 |           p90 |           max |
| ----------------------------- | --------: | ------------: | ------------: |
| files before → after          | 287 → 287 |   1,082 → 620 |   2,067 → 856 |
| recorded seconds              | 444 → 351 | 3,278 → 1,091 | 3,753 → 1,198 |
| slowest file in the run (s)   |   93 → 32 |      296 → 35 |      296 → 62 |

Small lines are untouched (46–81 files, 182–444 s: tiers 1–2 only); big lines drop to the budget plus the always-run
tiers (≈ 1,090 recorded s), whatever their size. The 3 FULL landings (toolchain inputs) keep the whole project minus
the files over 90 s. The Markdown-mark fix alone, on one path each: `apps/web/DESIGN.md` 623 → 75 files (2,881 →
556 s), `.agents/skills/ask-rephrased/SKILL.md` 623 → 75, `plugins/memory/README.md` 89 → 74; `docs/catalog/changes/*.md`
still reaches the 366 files that load the module listing it.

Wall time on cachyos for l-r78-hmr's selection: in the commit bodies.
