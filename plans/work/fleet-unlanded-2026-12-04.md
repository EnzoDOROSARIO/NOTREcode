# Fleet heads not on main — triage, 2026-12-04

Every non-empty mutable head outside `main@origin` whose bookmark the lander never pushed (319 candidate rows, 333 commits once divergent copies are split), classified against `main@origin` at R13-E.

## Method

1. **Stack, not head.** For each head, every commit in `::head ~ ::main@origin` is matched by exact title against main. A head whose whole stack is on main by title is LANDED (the lander cherry-picks, so ids differ).
2. **Patch.** `jj diff -r <head> --git` is checked with `git apply --check` in reverse (already in main → LANDED) and forward (still missing).
3. **Content.** The share of the head's added lines (4+ characters) present in main's version of each file; 90 %+ counts as LANDED.
4. **Reworded twins.** Titles are fuzzy-matched against main and the matching commit is read; a main commit that replaced the code makes the row SUPERSEDED.
5. Rows held as `@` by another workspace are never touched (ASK, "in flight"). Rescue and `keep/orphan` copies are SUPERSEDED or DROP when a landed branch holds the change.

## Counts

| class | rows |
|---|---|
| LANDED | 212 |
| SUPERSEDED | 66 |
| ASK | 9 |
| DROP | 25 |
| LANDABLE (now on the ready stack, or R13-F2's) | 17 |
| DEFERRED (R13-F2, rows in plans/31) | 4 |

Nothing was abandoned; every original revision is untouched. Phase 2 worked on duplicates only.

## Ready stack (on `main@origin` R13-E, bottom first)

Each revision keeps its original title. Gates on the tip: `node --run typecheck:all` (0 errors), `fmt:check`, lint ratchet (within caps), `lint:unused`, `lint:cycles`, `regen -- --check`, `map --check`, `features:check`, bundle size + budget tests, 1437 related unit tests, and the rows' own system tests (land, docker remove, notification forward).

1. `znyrokvo` docs(webmcp): measure which browser bridge an outside agent should use
2. `tpwpwwro` docs(runs): measure the recording cost on an idle M1 Pro
3. `llvvmvnp` bench(workspace-create): measure a new workspace against a cloning copy
4. `olpxvrsl` feat(fleet): pack plan shards from recorded test durations
5. `yuwmnyrv` feat(fleet): remember each test file's duration and answer tests.history (`makeStore` now `Effect.fn`, for the ratchet)
6. `wwwyruzw` test(pools): fail on a capacity grant that lends no share and never recurs (imports `SqlitePlatform`)
7. `nwqkmqxn` feat(pools): lend capacity by a fixed, window-share or recurring grant
8. `ssypnpxz` feat(memory, triggers): declare the Memory and Triggers screens' terminal scenes
9. `ynqszktm` feat(drafts, side-chat): declare the Drafts and Side chat screens' terminal scenes
10. `nytxlvqp` feat(watchtower): declare the Watchtower screen's terminal scenes (diff fixture typed with `SourceDiff`/`StatusChange`)
11. `znmvnrnq` test(tui): draw the Memory, Triggers, Drafts, Side chat and Watchtower scenes at 80x24 and 120x40 (frames re-recorded: today's chrome)
12. `vzmvkmzl` test(compute-docker): daemon errors cannot count as destroyed
13. `wuryxyxl` fix(compute-docker): require successful removal or confirmed absence
14. `ywskznzv` test(replay): domain errors round-trip through Schema
15. `oklpkzvo` refactor(replay,relay): Schema.TaggedError with message and hint
16. `owontzky` test(web): command catalog and sandbox failures are catchable by tag (`pageActions()` is a function now)
17. `sylpmmos` refactor(web): Schema.TaggedError for WebCommandCatalogError and sandbox reads (`readServed` now `Effect.fn`)
18. `opqwmrvv` feat(notification-os): forward notifications through a configured command
19. `zulpllpm` test(tui): the Checkpoints screen is served by the checkpoints plugin
20. `sopzoxom` refactor(checkpoints): own the /checkpoints terminal screen (+ regenerated `screens.gen.ts`, scene-picker counts, palette frames)
21. `kplzxvnl` test(config): compose a foreign overlay from a different home
22. `srvslqkm` feat(config): resolve portable named profile snapshots (+ regenerated `builtin-operations.gen.ts`)
23. `nqxpukxx` test(land): pin the scratch remote to main whatever init.defaultBranch says (bookmark `ci-green-land`, not under `ci-green`)

Dropped while landing: the gd11 fleet stack (superseded by ef2f285e6), the EventBus-required refactor and the gm7 maintenance stack (both now ASK), the slash-order fix (main already passes its test).

## ASK

1. `14e6d51c2a` dogfood-a2 fix "warn when a turn cannot use the CLI's tools" not on main; rescue copy, 4 files incl. VISION — still wanted?
2. `b3fa73bb70` dogfood-a1 fixes (setup step command, subscription without status probe) not on main; 9+ files, conflicts — still wanted?
3. `edbb47ed18` head content on main; unlanded a162bd1c is the earlier cli-commands plan opus-a1 now owns — leave to opus-a1
4. `e3f0b0a4cb` in flight (conflicted): @ of workspace imp-next-15-accounts-scenes — leave to its owner
5. `e9441fd1b2` in flight wip: @ of workspace agent-o9-perf-wins — leave to its owner
6. `7a89b01f29` 4-commit fleet-channel maintenance stack; landing it replaces main's federation hint for an address-less peer (flow-harnesses snapshots) with a vaguer one — design call: fleet channel vs federation channel
7. `4beb791015` CLI pre-dispatch perf (3 commits, CONFLICTS verdict); main reworked manifest dispatch (3bb425087, "serve a command on the boot that wrote its manifest") — re-measure before re-port?
8. `eed5f3d0b5` enables maocode/no-inline-schema-decode (rule + fixtures exist on main, not enabled in .oxlintrc.json) — enable rule? adds warnings under the ratchet
9. `e54129919f` in flight: @ of workspace opus-a1 (cli-commands-to-plugins plan) — leave to opus-a1
10. `5d1d899789` web: Running elsewhere cards at 390 + capture (4 commits), drawn against pre-Effect-UI views — re-port wanted?
11. `085da18202` web: approval-mode explanations + captures (3 commits); main 14ddf988f has the mode, not the explanations — re-port wanted?
12. `5efdf6192f` web-app: quota meters + account cards at 390 (4 commits); not on main — re-port wanted?
13. `8669af3125` backlog reconcile summary + recording (cov 2/253); not on main — still wanted?
14. `6bf44d2c64` project-checks auto-land (3 commits incl. red test): queue a finished thread for integration; not on main — feature wanted?
15. `e6609efd0e` fleet move: durable run safe points (2 commits); not on main — design call: fleet machine moves
16. `9a0487f4f3` fleet move: durable drain with one placement cutover (1116 lines); not on main — design call: fleet machine moves
17. `8ea4a2bd01` in flight: @ of workspace imp-g6-error-renderer — leave to its owner
18. `de9a1d54e9` in flight (conflicted): @ of workspace x-thread-diff — leave to its owner
19. `42a90c1d26` web ui-control refactor (WebUiController service) against code R-rounds keep reshaping; main still has makeWebUiController — re-port after the web UX rounds settle?
20. `1d7d10d34d` rebased cleanly but EventBus-as-required leaks into ~30 test signatures main added since (typecheck: Effect<…, EventBus / Scope>) — re-port: wanted?
21. `932fbdf42e` 1 unlanded: d056618f "name every blocking step in a piped mao setup" (apps/cli setup.ts); main 028274d9c touches the same command — small CLI fix: land or drop?
22. `d2c24e7df3` in flight: @ of agent-loc-gq76-20-sdk-ref-escaping — leave to its owner
23. `265dc8466c` in flight: @ of agent-loc-gq46-14-landing-queue-read — leave to its owner
24. `e38f905f09` red-only test of a security gap (generic grant starts owner-only run); no fix exists — needs the owner-start fix before it can land green
25. `06f74e1900` in flight: @ of workspace agent-web-ux-r13d-chips (R13-D) — leave to R13-D
26. `c189394d8b` undescribed, 2026-12-04, 24 PNG captures only (mentions/follow-ups), no workspace holds it — owner of the R13 captures decides

### Answers (R13-F2, 2026-12-04)

The maocode lead answered for the owner; originals were duplicated onto `main@origin`, never rewritten or abandoned.

1. 24 `e38f905f09` LANDABLE: the red test lands first, then `fix(runs): only the installation owner starts an owner-only run kind` (`ownerOnly` on `runKind`, one `ownerCaller` check on `runs.start` from any caller — CLI, trigger, plan step —, fork, resume, retry, skip, compensate and `runChild`).
2. 20 `1d7d10d34d` LANDABLE: the required service leaked into 198 files on today's main, not ~30. Each kernel owns one bus: the runtime profile as before, `startInstallation` and `hostedKernel` provide an in-process one, and tests call `makeKernelWithBus` (`@maocode/events-bus/testing`); `node --run typecheck:all` clean.
3. 21 `932fbdf42e` LANDED (`d056618f` is `1525b896` on main). 1 `14e6d51c2a` and 2 `b3fa73bb70` SUPERSEDED (main journals the approval policy as a Progress entry; main derives setup commands from the prompts and keeps probe-less subscriptions). 13 `8669af3125` LANDABLE (ported).
4. 8 `eed5f3d0b5` LANDABLE: warning, ratchet cap 75.
5. 7 `4beb791015` DROP: main already skips the manifest for the interactive and bare-flag argv (`interactive-pre-dispatch.test.ts` 5/5); the one argv form left (`mao -c --resume x`, a flag with a value) measured 529 ms against 481 ms median (10 alternating pairs, fresh homes, source entry, Apple M4, load 14-16), ranges 448-731 and 387-599 overlapping: no margin worth a port.
6. 14, 15, 16, 19 DEFERRED: rows in [plans/31](../31-deferred.md#fleet-heads-triage-owner-answers-2026-12-04).
7. 6, 10, 11, 12, 26 DROP: the keyboard and 390 px cards of 10 are row R13-F2 in [web-thread-ux.md](web-thread-ux.md); 11's mode hints and 12's quota meters are on main.

## All rows

| change | commit | bookmark | class | title | evidence | plan |
|---|---|---|---|---|---|---|
| wntmqylyswkx | 14e6d51c2a | rescue/emi/dogfood-target-a2 | SUPERSEDED | fix(agent-runtimes): warn when a turn cannot use the CLI's tools | dogfood-a2 fix "warn when a turn cannot use the CLI's tools" not on main; rescue copy, 4 files incl. VISION | R13-F2: main journals the approval policy as a Progress entry before the CLI starts (agent-runtimes turn.ts), not a log warning |
| nkykmpporqvw | b3fa73bb70 | rescue/emi/dogfood-a1-target | SUPERSEDED | fix(plugin-manager): render a setup step's command from this machine's answer | dogfood-a1 fixes (setup step command, subscription without status probe) not on main; 9+ files, conflicts | R13-F2: main builds the step commands from the prompts' answers (plugin-manager `derivedCommands`) and keeps a probe-less subscription (ai-accounts `answersNoStatus`) |
| roxnrnnoksqx | edbb47ed18 | rescue-a1-commands-to-plugins | ASK | feat(triggers): contribute `mao wake` and `mao triggers run` from the plugin manifest | head content on main; unlanded a162bd1c is the earlier cli-commands plan opus-a1 now owns | leave to opus-a1 |
| wltwxvwuukrl | e3f0b0a4cb | next-15-accounts-scenes | ASK | feat(web): draw the Accounts island in three sandbox scenes | in flight (conflicted): @ of workspace imp-next-15-accounts-scenes | leave to its owner |
| nvkmwwpzvpmy | e9441fd1b2 | push-nvkmwwpzvpmy | ASK | wip(perf): o9 perf-hunt notes and benches (unfinished) | in flight wip: @ of workspace agent-o9-perf-wins | leave to its owner |
| qvlyuurstyzx | 7a89b01f29 | gm7-fleet-maintenance | DROP | docs(harness): say how a fleet worker is maintained | 4-commit fleet-channel maintenance stack; landing it replaces main's federation hint for an address-less peer (flow-harnesses snapshots) with a vaguer one | R13-F2 (owner): dropped; nothing abandoned |
| loywstwtoqou | 4beb791015 | go1-interactive-pre-dispatch | DROP | feat(cli): skip the cached manifest for argv that cannot reach a generated command | CLI pre-dispatch perf (3 commits, CONFLICTS verdict); main reworked manifest dispatch (3bb425087, "serve a command on the boot that wrote its manifest") | R13-F2: main already skips the manifest for repl/tui/bare flags; the only delta (`mao -c --resume <id>`-style argv) measured 529 vs 481 ms median, overlapping ranges, load 14-16, Apple M4 — no margin |
| vpnxyokmvvwy | eed5f3d0b5 | - | LANDABLE | build(lint): enable maocode/no-inline-schema-decode as a warning | enables maocode/no-inline-schema-decode (rule + fixtures exist on main, not enabled in .oxlintrc.json) | R13-F2: rule on as a warning, ratchet cap 75 (today's count) |
| zptxymwrrypw | e54129919f | - | ASK | docs(plans): plan every cli command into its owning plugin and the cli assembled from the distribution | in flight: @ of workspace opus-a1 (cli-commands-to-plugins plan) | leave to opus-a1 |
| smoqzsoqsyqn | 5d1d899789 | gx22-elsewhere-phone | DROP | test(web): capture the Running elsewhere panel at 390 and measure it | web: Running elsewhere cards at 390 + capture (4 commits), drawn against pre-Effect-UI views | R13-F2 (owner): dropped; its missing keyboard and 390 px cards are row R13-F2 in web-thread-ux.md |
| rsvzmxmxzmro | 085da18202 | gx11-approval-mode | DROP | docs(web): capture the approval mode panel's four cells | web: approval-mode explanations + captures (3 commits); main 14ddf988f has the mode, not the explanations | R13-F2 (owner): dropped; per-mode hints are on main (tools-core approval-mode.ts) |
| wrwsxoqplrto | 5efdf6192f | gx13-accounts-quota | DROP | docs(web-app): capture the quota meters firing on Settings › Accounts, at 1280 and 390 px | web-app: quota meters + account cards at 390 (4 commits); not on main | R13-F2 (owner): dropped; quota meters with local reset times are on main (ai-accounts panel-detail.ts) |
| tqvprzspkrol | 8669af3125 | gb29-dogfood-backlog-cli | LANDABLE | fix(backlog): say what `mao backlog reconcile` settled, and compare its recording | backlog reconcile summary + recording (cov 2/253); not on main | R13-F2: ported onto main (README row re-added on main's table) |
| rlolozwmvkws | 6bf44d2c64 | gu16-auto-land | DEFERRED | feat(project-checks): take the queued landing back when done stops holding | project-checks auto-land (3 commits incl. red test): queue a finished thread for integration; not on main | R13-F2 (owner): landing stays explicit; plans/31 row |
| spyzrvvvlzvw | e6609efd0e | gh6-run-checkpoint | DEFERRED | feat(agent-loop): declare a native turn's move safe point after every receipt | fleet move: durable run safe points (2 commits); not on main | R13-F2 (owner): golden-rule-14 design note in plans/31 |
| zvklyypunulz | 9a0487f4f3 | gh8-drain-move | DEFERRED | feat(fleet): orchestrate a durable drain with one placement cutover | fleet move: durable drain with one placement cutover (1116 lines); not on main | R13-F2 (owner): golden-rule-14 design note in plans/31 |
| otrkmqqumsrl | 8ea4a2bd01 | - | ASK | fix(errors): keep the field, the guard reason and the operation hint in the plain view | in flight: @ of workspace imp-g6-error-renderer | leave to its owner |
| vunlmyzorpus | de9a1d54e9 | - | ASK | test(reviews): give the thread review test the time a scratch session costs | in flight (conflicted): @ of workspace x-thread-diff | leave to its owner |
| skkkoqnsqnku | 42a90c1d26 | ge8-git | DEFERRED | refactor(web): one WebUiController service; scoped forks for draft sync and cursors | web ui-control refactor (WebUiController service) against code R-rounds keep reshaping; main still has makeWebUiController | R13-F2 (owner): after the web UX rounds; plans/31 row |
| zplzvukwytwt | 1d7d10d34d | ge2-git | LANDABLE | refactor(events-bus): EventBus is a required service | rebased cleanly but EventBus-as-required leaks into ~30 test signatures main added since (typecheck: Effect<…, EventBus / Scope>) | R13-F2: ported; every kernel builder owns one bus (`makeKernelWithBus` in tests) |
| yozuomnpuorp | 932fbdf42e | - | LANDED | docs(dogfood): the CLI session on Linux, 9 findings ranked | 1 unlanded: d056618f "name every blocking step in a piped mao setup" (apps/cli setup.ts); main 028274d9c touches the same command | R13-F2: d056618f is on main as 1525b896 ("setup names every blocker…") |
| omwpmrnzmpnk | d2c24e7df3 | - | ASK | (no description) | in flight: @ of agent-loc-gq76-20-sdk-ref-escaping | leave to its owner |
| qzvkynyzvvnp | 265dc8466c | - | ASK | (no description) | in flight: @ of agent-loc-gq46-14-landing-queue-read | leave to its owner |
| xqsmruxwpxwv | e38f905f09 | gc13-git | LANDABLE | test(runs): demonstrate generic grant can start owner-only run | red-only test of a security gap (generic grant starts owner-only run); no fix exists | R13-F2: red test + owner-only fix (runs `ownerCaller` on every start path) |
| qtkuxzxmlxnl | 06f74e1900 | - | ASK | feat(web): compose in a contenteditable editor with atomic inline references | in flight: @ of workspace agent-web-ux-r13d-chips (R13-D) | leave to R13-D |
| ystynzqytysl | c189394d8b | - | DROP | (no description) | undescribed, 2026-12-04, 24 PNG captures only (mentions/follow-ups), no workspace holds it | R13-F2 (owner): dropped; nothing abandoned |
| lzvsowroossw | 8078e64fc1 | keep/orphan-lzvsowro | DROP | (no description) | undescribed/wip snapshot (2026-11-26), 5 files, keep/orphan-lzvsowro | abandon |
| wymrzvvzvqzl | 585702c2d1 | keep/orphan-wymrzvvz | DROP | (no description) | undescribed/wip snapshot (2026-11-26), 5 files, keep/orphan-wymrzvvz | abandon |
| ntrmuourkvvo | 75f997bd82 | keep/orphan-ntrmuour | DROP | (no description) | undescribed/wip snapshot (2026-11-26), 40 files, keep/orphan-ntrmuour | abandon |
| qyvnrslprqpo | 3fd7cfb656 | keep/orphan-qyvnrslp | DROP | wip: continue CLI contribution pilot | wip: CLI contribution pilot | abandon |
| vluwkqqmloxp | 7e359b3ddf | keep/orphan-vluwkqqm | DROP | test(transport): expect the sha256 subpath replay imports | main test already expects ./sha256 (browser-safe-server.test.ts:68); orphan inverse | abandon |
| qlzusvxzyumm | b733254318 | keep/orphan-qlzusvxz | DROP | (no description) | undescribed/wip snapshot (2026-11-27), 27 files, keep/orphan-qlzusvxz | abandon |
| kxvkvmwzypwo | afbb4a62c5 | keep/orphan-kxvkvmwz | DROP | wip(cli): restore mao tools (unfinished, do not land) | wip "do not land" | abandon |
| zsywkqmuwpqp | 80bd13a565 | keep/orphan-zsywkqmu | DROP | (no description) | undescribed/wip snapshot (2026-11-28), 67 files, keep/orphan-zsywkqmu | abandon |
| knqxmxpqqsst | 2df7125213 | keep/orphan-knqxmxpq | DROP | (no description) | undescribed/wip snapshot (2026-11-28), 2 files, keep/orphan-knqxmxpq | abandon |
| wtxzuxkkmoyx | 291f239762 | keep/orphan-wtxzuxkk | DROP | (no description) | undescribed/wip snapshot (2026-11-29), 9 files, keep/orphan-wtxzuxkk | abandon |
| xlyqrqxzpvmu | 422c257a24 | keep/orphan-xlyqrqxz | DROP | test(cli): re-record the devices baselines the plain sentences changed | orphan copy of the g6 baselines (needs the unlanded plain-sentence change) | abandon |
| wwtvqrmorzpw | 1b0f036a16 | rescue/cachyos/g6-error-renderer | DROP | test(cli): re-record the devices baselines the plain sentences changed | rescue copy of the g6 baselines | abandon |
| wwtvqrmorzpw | 91542f7488 | rescue/cachyos/g6-error-renderer | DROP | test(cli): re-record the devices baselines the plain sentences changed | rescue copy of the g6 baselines | abandon |
| pwmyvvtozqpu | 331e1af6cc | keep/thread-row-actions | DROP | (no description) | undescribed/wip snapshot (2026-11-29), 12 files, keep/thread-row-actions | abandon |
| yvrkyvxqupkk | 50d6f8a548 | gu28-dogfood-path-hint | DROP | docs(dogfood): U28's work item landed two days before it was cut | dogfood note whose point is that the work item had already landed; no product claim | abandon |
| xlyqrqxzpvmu | 9ba9d8ebe1 | keep/orphan-xlyqrqxz | DROP | test(cli): re-record the devices baselines the plain sentences changed | orphan copy of the g6 error-renderer baselines; live work is imp-g6-error-renderer | abandon |
| pmpnqvnoputv | de792ce2f7 | gq2-print-chat | DROP | test(cli): mao -p answers through the print entry the agent loop declares | red-only test, body says green is blocked by a missing seam; 3 divergent copies | abandon |
| pmpnqvnoputv | f833519a02 | gq2-print-chat | DROP | test(cli): mao -p answers through the print entry the agent loop declares | divergent copy of de792ce2 (red-only) | abandon |
| pmpnqvnoputv | 8146f9cf75 | gq2-print-chat | DROP | test(cli): mao -p answers through the print entry the agent loop declares | divergent copy of de792ce2 (red-only) | abandon |
| wkrzwtrlpyky | c46b1b3fd5 | gm20-webmcp-bridges | LANDABLE | docs(webmcp): measure which browser bridge an outside agent should use | applies cleanly; plans/work/webmcp-bridges.md absent on main | plans/work |
| mnuwurnoqmwm | 92a5875794 | gm25-records-bench | LANDABLE | docs(runs): measure the recording cost on an idle M1 Pro | applies cleanly; runs README lacks the M1 Pro measurement | plugins/runs/README.md |
| zuvtpkpprrnn | 540c63ca1b | gm17-workspace-bench | LANDABLE | bench(workspace-create): measure a new workspace against a cloning copy | applies cleanly; bench/workspace-create absent | bench/ |
| uuyuslturwxu | 0b4945a04e | gm9-test-history | LANDABLE | feat(fleet): remember each test file's duration and answer tests.history | applies cleanly; no tests.history on main | plugins/fleet |
| mymztpskqrpu | 975c01cad1 | gb14-capacity-grants | LANDABLE | feat(pools): lend capacity by a fixed, window-share or recurring grant | applies cleanly; no CapacityGrant on main | plugins/pools |
| uyrqtounkkyl | 5ca89df71f | gv23-tui-scenes | LANDABLE | test(tui): draw the Memory, Triggers, Drafts, Side chat and Watchtower scenes at 80x24 and 120x40 | applies cleanly; the five scene declarations + test absent on main | apps/tui/test, tooling/ui-scenes, 5 plugins |
| zokyssxluysu | 1b218da9b4 | gd3-git | LANDABLE | fix(compute-docker): require successful removal or confirmed absence | applies cleanly; main still discards rm exit (plugins/compute-docker/src/plugin.ts) | plugins/compute-docker |
| smnxtsqqupvk | 175dc97e80 | ge8-34-web-tagged-errors | LANDABLE | refactor(web): Schema.TaggedError for WebCommandCatalogError and sandbox reads | main still `class WebCommandCatalogError extends Error` (apps/web/src/web/ui-control/commands.ts:151) | apps/web, sandbox |
| olqlyotwkltx | 51eafeed8b | ge32-git | LANDABLE | refactor(replay,relay): Schema.TaggedError with message and hint | applies cleanly; relay/replay still use Data.TaggedError | packages/replay, plugins/relay |
| nosptruqzyux | 240dec17f1 | gp54-git | LANDABLE | feat(notification-os): forward notifications through a configured command | main backends have no configured forward command (cov 4/160) | plugins/notification-os, runtime builtin |
| mkvunpoquksl | 649ca39060 | gp50-git | LANDABLE | refactor(checkpoints): own the /checkpoints terminal screen | plugins/checkpoints/src has no tui/; /checkpoints still drawn by apps/tui | plugins/checkpoints, apps/tui |
| klnllzmoozrq | f24ee56602 | gc1-git | LANDABLE | feat(config): resolve portable named profile snapshots | patch applies cleanly; main has no `imports` on maocode.profile (plugins/config/src/profile-contracts.ts) | stack cf2c3fac+f24ee566: packages/runtime, plugins/config |
| qwmvyzmwotzo | fae30b5ed7 | ci-green-land | LANDABLE | test(land): pin the scratch remote to main whatever init.defaultBranch says | applies cleanly; main still runs plain `git init --bare` in tooling/land/test/land.system.test.ts | tooling/land/test |
| vsyunnonkwrx | 7c8f6bbf3e | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| mznxllyxypsz | 9a15fbcea8 | keep/orphan-mznxllyx | LANDED | wip | title on main as 7f58ad8c3 | none |
| uyxukktsmvwp | d227c5c791 | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| oyorkyoqtxkn | 11b7b0fdf5 | keep/orphan-oyorkyoq | LANDED | feat(artifacts): split local file source acquisition from byte storage | 94% of added lines on main (plugins/artifacts/src/local-source.ts) | none |
| qnqypyslpwwx | 71e22e6521 | keep/orphan-qnqypysl | LANDED | fix(transport): keep the client one chunk, and give the ACP tests a project on this machine | main "fix(acp): give the tests a project on the machine" | none |
| rrnswwtnkxyp | 92ec712725 | keep/orphan-rrnswwtn | LANDED | wip | title on main as 7f58ad8c3 | none |
| knlszmxvlwmo | 2d2d668ef2 | rescue/emi/e-provision-1 | LANDED | feat(ai-accounts): deny-by-default credential policy and accounts.provision contracts | title on main as cf87df988 | none |
| pvtptxyozxys | d259c7a420 | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| nlzplrpwmmuy | 39564002ff | push-nlzplrpwmmuy | LANDED | fix(web): activate a focused tab on Enter or Space | main a407223c6 "fix(docklayout): activate a focused tab on Enter or Space" | none |
| urzmrutynuls | 8c5798f4e6 | keep/orphan-urzmruty | LANDED | wip | title on main as 7f58ad8c3 | none |
| ywrsmuqlzzvk | 1878d21f31 | keep/orphan-ywrsmuql | LANDED | fix(cli): publish the home key whole so two terminals starting at once share a slot | main 4afbebed5 "publish the shared-server home key whole" | none |
| wkusovprpsqu | 201a2edb5f | rescue/emi/sw-reland-conflicts-b | LANDED | test(reviews): prove the pending panel draws two of three and opens the review | title on main as 90a633cb4 | none |
| xytuvwnmomrm | adcbd7ccfa | rescue/emi/gc23-x | LANDED | fix(cli): draw upgrade, lkg, compute and fleet with the shared vocabulary | title on main as 3d695b507 | none |
| lklpzruunskw | 3724d18288 | rescue/emi/fix-gn15-tui-agents | LANDED | feat(tui): give the agent presets an Agents screen | title on main as 5be93b146 | none |
| kuzltmuyomvl | 500c0359e7 | rescue/emi/fg-compositions | LANDED | feat(compositions): a Compositions panel that lists, opens and decides proposals | title on main as 53d1045aa | none |
| onuzrvxmvlsp | 4b05400cc1 | rescue/emi/emi-watchtower | LANDED | feat(watchtower): watch herdr, Clove and Kody, and keep the narrow tools off the catalog | title on main as 3c29284f1 | none |
| wwwvkwwvqvmn | d2273b3228 | rescue/emi/dogfood-a2-target-h | LANDED | feat(tui): name the starter-task keys where they are drawn | title on main as 15855aa05 | none |
| oyxuvtzwyosp | 9b6fce8788 | m1-a6-steps | LANDED | feat(plans): run a plan as rounds a condition proves, and park instead of failing | title on main as 0ce63287c | none |
| tkqkxlyqosyk | daf4583447 | rescue-fix-go18-pnpm | LANDED | fix(cli): tell an infrastructure plan from a receipt and a refusal | title on main as 6e219c61f | none |
| lmzvynwumkzo | 85700313b3 | - | LANDED | feat(team): join a team by link, and let an open team take a link holder in | title on main as e945834a6 | none |
| xxpksqupoqwr | 90650e1cf2 | - | LANDED | feat(team): sign several repositories, a join policy and people into the roster | title on main as 0bcd5848d | none |
| xlwouvmkrqmn | e4517da861 | - | LANDED | feat(team): bound the team feed in time and in flight, and keep its last answer | title on main as d75509390 | none |
| vvvvvtzlyoyq | f337d8ccc0 | - | LANDED | test(federation): a wedged peer fails as unreachable instead of hanging | title on main as 018072af9 | none |
| nqxxqvnmutml | c9b0801639 | - | LANDED | test(web): prove two people and an agent edit one space page at once | title on main as 200e55761 | none |
| sompszywxuls | dcb9fb3ca0 | rescue/emi/gc22-x | LANDED | refactor(config): draw the settings and profile screens with the CLI vocabulary | title on main as 3d8d333df | none |
| yzzqstpnpplw | 3b35874f27 | - | LANDED | test(lan): pin that a portal close answers a viewer on the LAN channel | title on main as ff35232b0 | none |
| nnryvlttplnn | 7a9e5504d9 | - | LANDED | feat(tui): give the agent presets an Agents screen | title on main as 5be93b146 | none |
| qmzyykutmsou | 5025a9cf9f | rescue/m1/gn25-dogfood-policies | LANDED | docs(plans): record the N25 dogfood of the Policies panel | title on main as 5a6e98761 | none |
| purwrywpsvvl | 7e463fb36f | rescue/m1/fix-gc12-x | LANDED | feat(cli): draw compositions, events and watchtower as screens | title on main as dc75a746a | none |
| supwylkqvxlr | 2bce05d095 | rescue/m1/gc17-x | LANDED | fix(threads): draw the thread screen for the terminal, not for a transcript | title on main as 4efaf8c7d | none |
| pwsypvonrumx | c5312ab30f | - | LANDED | feat(cli): draw compositions, events and watchtower as screens | title on main as dc75a746a | none |
| ptxtnvzkxuru | 0478f3d6c4 | rescue/emi/sw-o9-perf-wins | LANDED | docs(plans): run the o9 perf-hunt benches and record what they measured | title on main as 3b18c2a0b | none |
| slyxxypzlnrn | 310f7e6f84 | rescue/emi/sw-forge-poc | LANDED | poc(forge): measure snapshot, single-graph and kernel forging | title on main as fa3ffa5e6 | none |
| xqvnsvspoozk | 6e1a3310d1 | gm6-secrets-v2 | LANDED | docs(verification): capture Settings › Secrets on the v2 body | title on main as 300e066a8 | none |
| knoyskuyuwun | 0321b24b94 | gm4-portals-v2 | LANDED | feat(portals): ask the page for the Effect UI chip | title on main as edb621a93 | none |
| xmktnxylvwmp | 65a242496d | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| uvmtmlmkypsm | 0b1e8c9f08 | rescue/emi/gl22-quality-panels | LANDED | fix(web): lift the runs and processes panels to the phone touch target | title on main as ef37414a1 | none |
| tkkltyynzsyp | 8c93699ef7 | rescue/m1/fix-go17-pnpm | LANDED | fix(mcp): report a server whose secret does not resolve instead of rejecting the generation | 100% on main; main "report a secret no backend holds as its server's failure" | none |
| owqrlzmlvqyl | cc0c71917e | rescue/emi/gl15-otlp-jaeger | LANDED | feat(verification): offer the OTLP collector proof as a periodic check | title on main as 7b9ec6525 | none |
| rnxmqzzmvlku | 15f698e798 | rescue/m1/fix-e11-tui-plugins-configure | LANDED | feat(tui): configure a plugin and revert a plugin version from the plugins screen | title on main as c0daca1cc | none |
| kzyxnvsspqto | 768209cccd | rescue/emi/p6-cli-cold-start | LANDED | perf(cli): draw the REPL prompt before the runtime boots, not after | title on main as 803aad1f9 | none |
| kymtpzukwmyp | 77d9f15be2 | - | LANDED | feat(tui): configure a plugin and revert a plugin version from the plugins screen | title on main as c0daca1cc | none |
| rmmrnsrzlvsv | b857aba8db | landfix/dw29-duplicates | LANDED | refactor(runtime-contracts): one cache key, one token compare, one ProfileParts | title on main as 281ae4a18 | none |
| xunqsmnuuxnt | b07fcd94b5 | rescue/m1/fg-parallel-activities | LANDED | test(runs): prove two parallel steps wait on their own approval keys | title on main as 73b1be9c7 | none |
| tkxtytplmoto | c99345d529 | - | LANDED | test(accounts): pin that a listing never prints the credential value | title on main as 7b63a3476 | none |
| xwltnuorwlvs | 0a04a454e7 | landfix/dw7-archived-toggle | LANDED | fix(tui): let a paired agent reach the archived rows | title on main as 250ade6a0 | none |
| qkmprpuzmwsl | ee7a2e4aab | rescue/emi/dw31-close-a-screen-as-a-command | LANDED | feat(tui): let a paired agent close the screen it opened | title on main as be512c9d0 | none |
| xkmpyqwolktm | 32c46d92bf | - | LANDED | docs(plans): record the mobile web quality session at 390 px | title on main as 3b722c26b | none |
| wymuowmqqrwu | 02d471ce54 | - | LANDED | fix(tui): let a paired agent reach the archived rows | title on main as 250ade6a0 | none |
| yrqprzsqsqno | a94a5867d3 | rescue/emi/fix-gk24-dogfood-mistral | LANDED | feat(accounts): say what credit is left, and until when a spent account is skipped | title on main as 63e0bfce4 | none |
| vmszmwtnrnvr | 6209ed3315 | rescue/emi/gk1-whats-new | LANDED | feat(whats-new): per-plugin change notes, read once | title on main as 526c502af | none |
| qmputvvulkvt | 414647b632 | - | LANDED | feat(accounts): say what credit is left, and until when a spent account is skipped | title on main as 63e0bfce4 | none |
| kvvovpkukmmx | 6ba762e8eb | p2-perf-web-tui | LANDED | perf(bench): measure a long TUI transcript and the web page on 5 000 messages | title on main as 2285a8eba | none |
| spvknssnxpot | adb080c3a3 | p3-devenv-tools | LANDED | feat(doctor): check the developer toolchain of the host against one manifest | title on main as c57c9c19d | none |
| kqskxyuvumus | be0d9eaf19 | rescue/emi/p1-perf-cli-server | LANDED | perf: measure where a boot, a turn and a bus append go, and fix the benches that hid it | title on main as 681ba6a5d | none |
| qlktqnyzmvto | ef5dd05be1 | f1-eui-phase2 | LANDED | feat(web): let a plugin Module body draw an Effect UI component | title on main as 8df7c0b3b | none |
| ppsyqypmkqlq | 41574a07d9 | - | LANDED | test(web): prove the composer and the phone drawer on WebKit | title on main as ab7ed8930 | none |
| xxounkpuvtnm | d45c13c04f | - | LANDED | feat(fleet): a read-only /fleet screen listing the coordinator's workers | title on main as 4e1945a4f | none |
| krxxotsxpuwv | 6033ff78a5 | - | LANDED | test(web): prove the board's attributed done line names the actor, the person and the reason | title on main as 37b893ad0 | none |
| zrqtluvlqkow | b5ee910fb0 | - | LANDED | test(cli): prove a preview-first command asks before it writes | title on main as 3120e4f01 | none |
| rzxklkyonlkz | fdc5946016 | rescue/emi/gi10-tui-devices | LANDED | feat(relay): a /devices screen listing paired devices and revoking one | title on main as e79c018c6 | none |
| nlkxqwwossuu | 2321767ee2 | - | LANDED | test(cli): prove mao setup walks, skips and resumes on a real terminal | title on main as ea336a6da | none |
| zyksvvqqztrs | 94420d0547 | - | LANDED | test(reviews): prove agent-then-human parks an accept for a person | title on main as 5e15c6ef7 | none |
| wwyvykuuqqyz | fa478bcf24 | - | LANDED | feat(fleet): a read-only /fleet screen listing the coordinator's workers | title on main as 4e1945a4f | none |
| uuznutxotusk | 27447566ae | rescue/emi/gh2-runs-panel | LANDED | test(runs): prove the runs panel lists, filters per instance and navigates | title on main as fbc28c212 | none |
| zxxxvxxnmqpt | a5618b4601 | gf2-protocol-fixture | LANDED | test(agent-runtime-contracts): prove a third-party protocol substitutes, and an unknown id is refused by name | title on main as 4072a57f5 | none |
| wqnpxmuyysmr | 1ce3499eca | rescue/m1/gh17-webkit | LANDED | test(web): prove the composer and the phone drawer on WebKit | title on main as ab7ed8930 | none |
| zplmzpvtonom | c8f00db1b3 | rescue/emi/fix-e2-self-improve-ceiling | LANDED | feat(self-improve): charge the retro to its own participant under a daily ceiling | title on main as d011957dd | none |
| zplmzpvtonom | 6fffff0765 | rescue/emi/fix-e2-self-improve-ceiling | LANDED | feat(self-improve): charge the retro to its own participant under a daily ceiling | title on main as d011957dd | none |
| xnrlyllokmtp | 7a445f535c | rescue/m1/fix-c4-tui-config-screen | LANDED | feat(tui): a Config screen that lists what differs from the defaults, and unsets it | title on main as 2c03ed4ed | none |
| xnrlyllokmtp | 3a1f392c75 | rescue/m1/fix-c4-tui-config-screen | LANDED | feat(tui): a Config screen that lists what differs from the defaults, and unsets it | title on main as 2c03ed4ed | none |
| wuqxkmypxqvy | 22377d662e | rescue/emi/e18-default-tui | LANDED | test(cli): prove bare mao opens the TUI when the installation says so | title on main as 5a1d083e8 | none |
| wuqxkmypxqvy | b52b50160b | rescue/emi/e18-default-tui | LANDED | test(cli): prove bare mao opens the TUI when the installation says so | title on main as 5a1d083e8 | none |
| pynpssoyryul | 44e624547f | rescue/m1/e11-tui-plugins-configure | LANDED | feat(tui): configure a plugin and revert a plugin version from the plugins screen | title on main as c0daca1cc | none |
| pynpssoyryul | 46bd205837 | rescue/m1/e11-tui-plugins-configure | LANDED | feat(tui): configure a plugin and revert a plugin version from the plugins screen | title on main as c0daca1cc | none |
| vlqlpxmqorlk | 2e3bde5b3b | rescue/m1/d9-tui-ux-c | LANDED | feat(tui): keep each thread's unsent draft apart | title on main as bb2854f37 | none |
| vlqlpxmqorlk | 44367dc105 | rescue/m1/d9-tui-ux-c | LANDED | feat(tui): keep each thread's unsent draft apart | title on main as bb2854f37 | none |
| rlyzqnuxkpnl | f08a7d555c | rescue/emi/c10-theme-accents | LANDED | feat(web): paint the Foldkit widgets in every theme's accent | title on main as 4061e14bb | none |
| rlyzqnuxkpnl | 665936ec26 | rescue/emi/c10-theme-accents | LANDED | feat(web): paint the Foldkit widgets in every theme's accent | title on main as 4061e14bb | none |
| vvlyxsxlxouz | 60ea8bf394 | rescue/emi/fix-g5-best-of-n | LANDED | test(best-of): cover a two-attempt batch, the discard refusal and a cancelled fan-out | title on main as 4f627897f | none |
| qvnvoouruwqr | 7c3ffea930 | rescue/cachyos/g1-os-sandbox | LANDED | feat(tools-core): confine shell.run in an OS sandbox, off by default | title on main as b269d9483 | none |
| qvnvoouruwqr | a251a63ead | rescue/cachyos/g1-os-sandbox | LANDED | feat(tools-core): confine shell.run in an OS sandbox, off by default | title on main as b269d9483 | none |
| xmyvywsntmqq | 421e611f1c | rescue/cachyos/g16-cli-shortcuts | LANDED | feat(cli): let an installation repoint its shorthand letters | title on main as cc4cfd87b | none |
| xmyvywsntmqq | 03aa6eb8e8 | rescue/cachyos/g16-cli-shortcuts | LANDED | feat(cli): let an installation repoint its shorthand letters | title on main as cc4cfd87b | none |
| ymkzulqutyus | b270b7fc4a | rescue/m1/next-10-shot-error | LANDED | fix(verify): name the viewport, route and text a shot never showed | title on main as 53a200e42 | none |
| ymkzulqutyus | 579545677f | rescue/m1/next-10-shot-error | LANDED | fix(verify): name the viewport, route and text a shot never showed | title on main as 53a200e42 | none |
| xumlulzqwnxm | 49d34f79fa | emi-a1-thin | LANDED | test(composition): refuse a manifest declaration its own imports do not name | title on main as d0260a8f3 | none |
| nqrpztzmysnk | 57b0eebe88 | rescue/m1/gv43-foreign-binaries | LANDED | ci: probe the help session and the process tests on Windows | title on main as 4afed7920 | none |
| pspwouyrtnvt | 818efc2484 | rescue/m1/gs15-tui-subagents | LANDED | chore(tui): regenerate the screens the delegation plugin declares | title on main as 1ffe23fb5 | none |
| pytpsmmzqltq | 7404dfc804 | rescue/emi/gu4-cache-audit | LANDED | docs(plans): chunk 5 of the remote cache landed | title on main as 21e1256da | none |
| yuzsvynmymux | d0f82bb248 | rescue/emi/gu12-12-goals-empty-action | LANDED | test(goals-ui): an empty panel must offer New goal, not a CLI line to copy | 97% of added lines on main; main "feat(goals-ui): create a goal from the empty panel" | none |
| oskzxqtkksmm | 2ab4c6c402 | rescue/emi/gu11-11-approval-sentence | LANDED | test(web,tui): refresh the approval evidence the new sentence moves | title on main as cb1b396f7 | none |
| llmuzosspqnk | 1d9d77326f | rescue/emi/gu1-test-record | LANDED | docs(test-select): when the map is refreshed, and the four rules that refuse it | title on main as 3cce26835 | none |
| pylkxqnpnwrp | 10dfe8b149 | rescue/emi/gp17-mail-read | LANDED | test(agent-mail): prove a mail's read state crosses kernels | main "test(agent-mail): prove a mail's read state crosses kernels on one home" | none |
| lyqkvwunvury | 8f6a40a912 | rescue/emi/ge27-pair-name-flight | LANDED | fix(pair): keep the name the person submitted | title on main as 9a2a80e49 | none |
| ksukyyrmlzrw | 4072972e82 | rescue/emi/ga26-session-idle | LANDED | feat(web-app): list each browser session with its last activity and idle ending | title on main as a29df26d7 | none |
| vmllnlnqmkkp | 53261b8990 | rescue/emi/fix-gy21-knip-codemode | LANDED | chore(knip): hold the codemode slice at zero unused exports and types | title on main as 881fc2adc | none |
| pxnwqqtmzlvo | ef1d74deab | rescue/emi/fix-gw6-page-workspaces | LANDED | feat(workspace-jj): contribute mao workspaces recipe and create from the plugin manifest | title on main as e38eb2e08 | none |
| kwtyontozzyz | ccc97cc51e | rescue/emi/fix-gt12-team-privacy | LANDED | fix(team): redact a feed row's title through the federation redactor | title on main as 590e3d5e5 | none |
| zpvxrprvywwp | 417789e6c8 | rescue/emi/fix-gr27-dogfood-knip-memory | LANDED | docs(dogfood): report maocode's own agent sweeping plugins/memory's dead code | title on main as a5fd8c6b0 | none |
| sxsszsyuynlr | af04ea5a53 | rescue/emi/fix-gq7-plan-from-todos | LANDED | chore(regen): follow plans.fromTodos into the generated snapshots | title on main as 9d67e5767 | none |
| sxrwmwnzmklt | bf5fd1cdeb | rescue/emi/fix-gn3-prompts | LANDED | test(web): open the Prompts panel at 1280 and 390 and copy a prompt in it | title on main as 6b5ce02d4 | none |
| pxrsynsutkrv | ba8d3e3df5 | rescue/emi/fix-gh10-epoch-reaper | LANDED | feat(fleet): reap what an old epoch left before a worker serves a frame | title on main as 047e50e57 | none |
| tnzqrvlssmkx | c49645d8d3 | go16-pnpm | LANDED | chore(regen): regenerate the builtin CLI operation snapshot | title on main as 4866f73ae | none |
| mtsqzskyyows | 84f4c795b6 | - | LANDED | feat(runs): contribute `mao runs watch` from the plugin manifest | head reverse-applies; its unlanded ancestor 83cfa549 superseded by main 1ac17d1aa | none |
| vvtklwkyzsnw | 508da5109b | gf4-tui-fleet-landing | LANDED | chore(regen): list the fleet screen after the rebase | patch reverse-applies on main | none |
| lrnzrsvymszs | 9723d3a3d3 | gu13-thin-client-boot | LANDED | test(cli): show a --remote-url read boots the runtime it does not need | title on main as 9273507d0 | none |
| qmwmxzxmpmwq | e486a221d5 | f6-provisioning-c2 | LANDED | refactor(ai-accounts): keep provisioning schemas and header encoder module-local | patch reverse-applies; main "keep provision-only schemas and the header encoder file-local" | none |
| kxxzzmzzmszu | 2044aeafbf | - | LANDED | feat(runs): contribute `mao runs watch` from the plugin manifest | title on main as ad9a1da1d | none |
| utpwomtyknpn | 5ef5dbf02a | - | LANDED | fix(cli): reconcile contributed commands after rebase | title on main as 95052959c | none |
| vwlmqwntrsxx | 875ecf5bd9 | gc22-org-reporting | LANDED | test(members): reporting lines and agent hiring approval | title on main as 633463f72 | none |
| tvyyvszlrmtq | 5e8994d46b | - | LANDED | feat(runs): simulate a person-written step list | title on main as 3c6eeb0f5 | none |
| tvlynqtmzswz | 9fce89eac1 | gc15-pi-protocol | LANDED | test(agent-runtimes): expose missing pi registration | title on main as 17a6fc1a1 | none |
| truuspprkmwz | e49633d189 | - | LANDED | fix(runs/tui): Enter says "Open trace", the web Runs panel's own noun | title on main as 6005dbf09 | none |
| qlwouzqswyqx | c0f334f1b4 | - | LANDED | feat(tui): name the next setup step in a /setup screen | title on main as c6f761173 | none |
| nrxpozrsyzkw | b337e0bfe1 | - | LANDED | feat(verification): check the three gh integrations against the real CLI | title on main as e8313000b | none |
| klxnrrztxplv | 2d863d7955 | - | LANDED | test(backlog): validate the Linear documents against Linear's own schema | title on main as bd90d9964 | none |
| wtvtrkyoqpwz | 025d9c9139 | - | LANDED | test(docklayout): prove a frame repaints when the page switches its scheme | title on main as d66bcba98 | none |
| yrtwwztnsrky | 77fa696955 | - | LANDED | refactor(config): the profiles and config TUI screens read the plugin's own Schemas | title on main as 12d587b29 | none |
| vlsvkylsswzn | c361bd64cd | - | LANDED | refactor(secret-stores): find secret-tool on first use, not at setup | title on main as de0feebc9 | none |
| ltynmxmzukzu | 809c5b5f65 | - | LANDED | feat(cli): serve a command on the boot that wrote its manifest | title on main as a0878eac1 | none |
| wtznzzmmxksm | 3e5975d882 | rescue/m1/gn4-4-night-exposures | LANDED | feat(mcp,federation): expose `runs.simulate`, `watchtower.runs` and the cached remote threads | title on main as 07987137b | none |
| oonzvvmkttrv | fd7e0e945a | - | LANDED | test(cli): require every kept core command's reason to open with keep: | 100% of added lines on main | none |
| ynksryymxkoq | a30a231f49 | rescue/m1/gj25-25-repl-first-use | LANDED | docs(bench): report the first usable REPL on the shipped bundle | title on main as a5a903a30 | none |
| zzvsurttpwmr | 10c6650bde | gj27-27-context-usage | LANDED | docs(cli): record the context-token comparison, pending a provider capture | title on main as 10a7428ae | none |
| yszpwxxxpymr | 9d224697b5 | gj30-30-dogfood-preset | LANDED | docs(dogfood): report the preset stale-preview dogfood session | title on main as 8ca3da9ad | none |
| nxvunnutrmss | 13f5e81db4 | gj29-29-dogfood-diagnostics | LANDED | docs(code-intel): record the J29 dogfood, its real signal and what a runner needs | title on main as cd5afd229 | none |
| rllntopolwsx | 2457566d38 | gb16-runs-simulate | LANDED | docs(runs): say what a seeded simulation answers and what it cannot | title on main as b757cf324 | none |
| uxtnpstqkrmo | e2feec62d1 | - | LANDED | docs(web): capture the version list and its revert at 390 | title on main as cf80050c3 | none |
| vrqssrruoyzs | 7aae62e8b1 | gh14-cross-host | LANDED | perf(web): load the plugin island table with the first island opened | title on main as a83c15f79 | none |
| ykmonwptulzx | 31160e1618 | ga21-activity-triggers-url | LANDED | test(web): prove the activity and trigger choices are the address bar's | title on main as 5d467425d | none |
| xovwvxsznkty | 374f2e5c1a | - | LANDED | feat(web): search the Skills section, and open one skill, from the address bar | title on main as 5f6297f03 | none |
| lzumnwxrupms | 1322c622e1 | - | LANDED | fix(cli): one plain sentence per failure, internals only with --verbose | title on main as fe909dbc1 | none |
| tuksnwyxvztp | 433f8b7aef | - | LANDED | test(plugin-manager): serve a marketplace from git and from an npm registry | title on main as 8ab72cbf0 | none |
| rqtnsonvovno | 3d2c5db08e | rescue/emi/fix-gp16-question-verify | LANDED | test(project-checks): prove afterTurn verify redrives one real turn | title on main as ce81c45bc | none |
| pxltmmyyoztw | 445f3522f1 | - | LANDED | docs(drafts): capture a shared draft after an IME commit | title on main as 59214d834 | none |
| upnortomozvt | 2588d1917f | - | LANDED | test(project-checks): prove afterTurn verify redrives one real turn | title on main as ce81c45bc | none |
| npsxztpnqoyl | e1abb590d6 | - | LANDED | docs(dogfood): report maocode's own agent sweeping plugins/memory's dead code | title on main as a5fd8c6b0 | none |
| qtwlwlrvswzv | 344e0b14c5 | - | LANDED | feat(agent-browser): draw the thread browser as a panel beside its thread | title on main as e3349debe | none |
| koynwswptwnn | e9ac067fb9 | - | LANDED | chore(knip): list the jj pin check as an entry it launches by path | title on main as d5b1507bc | none |
| utunpzossxpv | 853336a7eb | - | LANDED | chore(knip): hold plugins/events-bus to zero unused exports and types | title on main as ca2ac5920 | none |
| vnpvtqmxsums | 131ed22d76 | - | LANDED | docs(leftovers): name the daemon and the harness home in the ledger | title on main as f1c953014 | none |
| skkqsvpnwvkz | c4d309b2fc | - | LANDED | test(leftovers): prove the island section on the real Settings page | title on main as 989596ddd | none |
| vrqywvlkxtmy | a39e8b67a8 | gv1-backlog-ready | LANDED | chore(backlog): land the Ready work panel's four captures | title on main as 49ebb8701 | none |
| mmnttyyslovu | 3bde8d6fe8 | - | LANDED | docs(ai-accounts): record the provision session and list the CLI surface | title on main as 356b3b0aa | none |
| zpxyuwrmmomv | 2cb5dc939f | rescue/m1/gu20-watchtower-runs | LANDED | docs(watchtower): document the owned schedule and its receipts | title on main as 0d0032752 | none |
| xzokutqvrzlo | b339b8dd9d | - | LANDED | fix(host): probe the network wrapper once per process and refuse with the fix | title on main as 489cb8763 | none |
| kvmnsqnrkvll | 2460fb5878 | gw7-pnpm | LANDED | fix(web): keep the shown dock tab inside its strip | title on main as adc1834f3 | none |
| qnwmlrpptmnr | 913536bbe1 | - | LANDED | test(cli): prove bare mao follows cli.defaultInterface on a real terminal | title on main as 7204a54ff | none |
| oqpzoystyqlp | 0c08fcf04a | - | LANDED | docs(plans): the P27 dogfood session, its friction and the two it could not fix | title on main as 492b890be | none |
| sovwsznnysmr | 301bba7102 | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| lrkzmqpmslmw | 30206423eb | - | LANDED | feat(tooling): hold the fleet lead's lessons as configured decisions and tests | title on main as badae6420 | none |
| mwqzktxozmkw | a654a949a2 | - | LANDED | feat(members): a share can carry a deadline, and a steer ask is a request | title on main as fa8c5c186 | none |
| qorqmsmtutqz | 01693ad323 | rescue/m1/gt24-members-requests | LANDED | merge: deliver T24 on current main over the earlier attempt | 100% of added lines on main; main fa8c5c186 + members/src/requests.ts join requests | none |
| xrourqlksvnt | 1048ba7236 | push-xrourqlksvnt | LANDED | poc(forge): measure snapshot, single-graph and kernel forging on emi-wsl | 97% on main: "poc(forge): measure snapshot, single-graph and kernel forging"; @ of p-forge-opus | none |
| tlzyklszxtvz | d0460205d0 | - | LANDED | test(tui): keep the empty-refusal skills screen off the machine's other harnesses | patch reverse-applies on main | none |
| nprusvzonxxw | a753b97ffd | - | LANDED | feat(fleet): reselect an available remote test worker after loss | title on main as 7d887cd74 | none |
| upywoklywxnk | 12f647f69b | - | LANDED | fix(tooling): read host load, the run directory and stderr as services | 97-100% of added lines present; main 53696d0f8 | none |
| znmrkwsmkqmq | c8978bfc25 | - | LANDED | feat(plans): expose an orders preview with immutable execution inputs | title on main as 6e7803a2f | none |
| mrylwunuumww | f07d60e152 | ga2-git | LANDED | docs(cache): record cold build and cross-home restore | title on main as 315a9ae5d | none |
| zllxqwxlrkll | 676cc3f8f2 | - | LANDED | feat(antislop): ratchet exported Effect.gen arrows toward Effect.fn | title on main as c0add9a95 | none |
| zqpuklzrxpzx | 683f724e85 | land-ga8-git | LANDED | docs(plans): index the Our Free Model plan and record its VISION line | main plans/work/README.md indexes our-free-model-maocode.md; plan file on main | none |
| rxrosvkqzzzl | 25d9f06f99 | - | LANDED | docs(cache): record cold build and cross-home restore | title on main as 315a9ae5d | none |
| ptvrspnlmqyn | 9800a80578 | dogfood-mao-fleet-2 | LANDED | docs(plans): round 2 of the mao-fleet dogfood after F1-F21 | 99% of added lines on main (plans/work/dogfood-mao-fleet-*) | none |
| trppknlztznp | a1c95faadb | - | LANDED | fix(integration-queue): pick a check's failing line by what it says | title on main as bf215209f | none |
| qzurorokrynr | a7d4cc4c8d | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| qzurorokrynr | 29e1a19dd7 | - | LANDED | feat(docklayout): a phone's More panels button lists every open panel | title on main as 9dae6820b | none |
| zlnlltwnzywr | 8357df3d24 | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| opmpxwtpruqv | fa99a06f75 | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| nywxyqsuklsn | 0575b78c1f | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| kwnnrxppmnov | 3a46da202c | gp14-git | LANDED | feat(project-checks): checks.select on every channel | title on main as 0bd26c158 | none |
| xorkpwxxwkvr | adb026939d | - | LANDED | docs(observability): document hourly usage | title on main as 343d88061 | none |
| tqwloysnqzlk | 1cbc61793f | gp17-git | LANDED | feat(web): a Refresh catalog button in Settings › Models | title on main as 0818cc33c | none |
| movpszqwxlwl | 63e555cde3 | gp49-git | LANDED | feat(sessions): reindex enabled sources every indexMinutes | title on main as 8449615f2 | none |
| oykvzmrqwmzo | b8b6d88e9a | gp43-git | LANDED | feat(ai-accounts): contribute an accounts.quota trigger source | title on main as a0791cdf7 (empty) | none |
| oykvzmrqwmzo | 912a8934a1 | gp43-git | LANDED | feat(ai-accounts): contribute an accounts.quota trigger source | title on main as a0791cdf7 (empty) | none |
| oykvzmrqwmzo | cd4e2abe12 | gp43-git | LANDED | feat(ai-accounts): contribute an accounts.quota trigger source | title on main as a0791cdf7 | none |
| wtxuksmxxxuo | f03461ab9f | gp51-git | LANDED | feat(processes): record the starting thread and filter the list by it | title on main as 90c2afd6f | none |
| uunxtutqyzqq | 52dd0152f2 | - | LANDED | docs(ci-providers): record the CircleCI hourly throttle and its one owner step | title on main as 52309b266 | none |
| rkoyvwluunzz | 2759e984d2 | gq41-9-phone-tab-overflow | LANDED | test(docklayout): prove a phone switcher has no way past its strip’s edge | title on main as 32816da23 | none |
| rkoyvwluunzz | 524428727c | gq41-9-phone-tab-overflow | LANDED | test(docklayout): prove a phone switcher has no way past its strip’s edge | title on main as 32816da23 | none |
| rkoyvwluunzz | 268351c094 | gq41-9-phone-tab-overflow | LANDED | test(docklayout): prove a phone switcher has no way past its strip’s edge | title on main as 32816da23 | none |
| pyzsunotnwly | 0fa7d9018d | - | LANDED | docs: point the SQLite examples at SqlitePlatform | title on main as df40f693d | none |
| sutkosrzsrks | de9ddab59d | - | LANDED | feat(storage-sqlite): export SqlitePlatform from the package root | title on main as 81eb44ff7 | none |
| osqltlnwktyv | ff7c58a1cc | rescue-gn4-git-ff7c58a1c | LANDED | fix(mcp): provide actionable refusal and schema hints | title on main as 22cf09d45 | none |
| ozqtzwpxopwu | f4eecff416 | - | LANDED | fix(cli): spell `mao tools list` and put the history recovery after its rows | title on main as 45528dbd9 | none |
| rkuvmnolvuvo | 9cd24fbf44 | rescue-gn1-git-9cd24fbf4 | LANDED | fix(plugin-host): refuse history targets that drop plugin files | title on main as 002da1ada | none |
| zukvmtkvmpkx | 550b638af1 | - | LANDED | fix(config): export installed settings and clarify no-op imports | title on main as 5d00399d3 | none |
| slvksmokkmkx | e6f9ab0dff | - | LANDED | docs(plans): a quality session over plugin management on the CLI | title on main as 9304c68d7 | none |
| zzmmzmkzukwx | b5cdd219d0 | rescue/emi/gq94-sqlite-aliases | LANDED | docs: point the SQLite examples at SqlitePlatform | title on main as df40f693d | none |
| xxwkqwwxxrzv | 9c1768b207 | - | LANDED | test(web): keep the short-viewport captures and the measured transcript | title on main as fb07d01f4 | none |
| sxxswzmvmmuu | 2f7aa11fd4 | - | LANDED | test(web): check Settings header touch targets | title on main as 920e505bb | none |
| nzknlolmookm | 50ee3bab61 | - | LANDED | test(plugin-surfaces): drop the assertion that reads back the fixture’s own text | title on main as 78b794808 | none |
| ztosuszxoptz | dc21ae9b71 | - | LANDED | fix(web-app): answer /catalog.json with 204 when the build carries none | title on main as e248f0c9f | none |
| ukxmvksvqqvy | 35caba1394 | gn3-git | LANDED | docs(quality): index the real-account follow-up | title on main as 375f23393 | none |
| nkvyqzstyllk | 15eba3b1b5 | - | LANDED | fix(fleet): let a worker join a home whose pid marker names itself | title on main as ba374b5c9 | none |
| kzrqltwqoozu | 3039e9f8c0 | gm19-git | LANDED | docs(ci): transfer throttle state before flipping the timer | title on main as 8c9ed4652 | none |
| zryouznwwurp | d1ca46ea27 | - | LANDED | test(cli): give remote-servers' cancel hook the measured serve drain | title on main as 65e180f9f | none |
| zpompnyqtsxu | 38b4e1a8f4 | - | LANDED | fix(runtime): probe enrolled endpoints without redirects or fallback credentials | title on main as e8a856394 | none |
| tmprtktlnqkz | bb9060d646 | - | LANDED | feat(ai-accounts): list OpenCode models for one enabled account | title on main as e13a448b6 | none |
| ymtkqnllvrqr | fbbab71851 | - | LANDED | feat(federation): fork under its own narrower child grant | title on main as e81e3e648 | none |
| kzytsxwsltqq | a7198976c8 | - | LANDED | fix(workspaces): resolve omitted project at the operation boundary | title on main as ce91fa874 | none |
| lrvvwxkonrlt | 980b3d6142 | - | LANDED | fix(ci-circleci): price a throttled run at the 647 credits a full run measures | title on main as 98d5397e9 | none |
| wzvuknxnmmsx | 239660e235 | - | LANDED | test(tui): wait for the screen rows before pressing a row action in the result inspector | title on main as c809011c7 | none |
| lnqyknpwxyxx | e05703aba3 | - | LANDED | test(code-intel): wait for the server to log the didOpen before reading it | title on main as 12c6c3de0 | none |
| opxltymkwxzo | 2d77e64636 | - | LANDED | test(team): accept either denial the revocation race ends a watch with | title on main as 7aee9262c | none |
| sxnwkmqvypyp | 600f267bac | - | LANDED | perf(docklayout): trim the eager layout chunk back under its budget | title on main as 9cc4fd6fc | none |
| pstsnmkuxssn | 434de8c8e2 | - | LANDED | test(tui): keep the border column when folding durations in /runs frames | title on main as 149af7cf8 | none |
| yxxzplymvuxo | 8e24d2d686 | gr8-git | LANDED | fix(tooling): read host load, the run directory and stderr as services | 97-100% of added lines present; main 53696d0f8 "write host pressure beside a failing Vitest case" | none |
| pynprpqmmmmx | bbaace2aae | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| xosvztmpplpy | c5f8b1f9d3 | - | LANDED | wip | title on main as 7f58ad8c3 | none |
| kxpxotnkttvy | ccdd3e4932 | keep/orphan-kxpxotnk | SUPERSEDED | fix(artifacts): brace the card's nested result scan | orphan 11-27 artifacts card; artifacts reworked on main | abandon |
| ymzyvtusnvzt | 98d5c914ca | rescue/emi/e0-widening | SUPERSEDED | chore(lint): lower the caps the widening fix earned | lint caps rewritten on main | abandon |
| mkunovomxxvz | 4bb04623bb | rescue/emi/e0-unknowns | SUPERSEDED | refactor(lint): give an open record a concrete value type, and regenerate the SDK | e0 lint sweep; superseded by main lint cleanups (patch no longer applies) | abandon |
| qltwtmsnmvkt | 12ace1559e | rescue/emi/e0-typeof | SUPERSEDED | style: keep the boundary hint helper on one line | e0 sweep; packages/kernel/src/boundary.ts changed since | abandon |
| ytzlqztxqnpn | 2f7d24db08 | rescue/emi/e0-params | SUPERSEDED | refactor: name the values erased operations carry instead of `unknown` | e0 sweep, 32 files, patch no longer applies | abandon |
| lrutuwzqpxqt | 8e0f864778 | rescue/emi/e0-knip-d | SUPERSEDED | chore(knip): declare the entries a runner loads by path and drop dead catalog entries | knip entries rewritten on main (knip.jsonc) | abandon |
| llqpqnxukmxm | 2c77bc4cf7 | rescue/emi/e0-knip-c | SUPERSEDED | chore(plugins): drop the exports, types and dependencies nothing imports | e0 knip sweep; main "chore: drop the exports and declarations nothing uses" | abandon |
| kqnppwmkpvxs | 861dbe1169 | rescue/emi/e0-knip-b | SUPERSEDED | chore(plugins): drop the exports, types and dependencies nothing imports | e0 knip sweep; main "chore: drop the exports and declarations nothing uses" | abandon |
| oolqpxswkoky | d9b3c06d51 | rescue/emi/e0-knip-a | SUPERSEDED | chore: refresh the lockfile for the moved platform dependency | lockfile churn; head content on main | abandon |
| uyrznmptllnl | 826a61794b | rescue/emi/e0-errors | SUPERSEDED | refactor: fail supervisor and workspace setup with domain errors | main "refactor(lint): fail the supervisor setup with a tagged error and a hint" | abandon |
| wzpnxtuskoky | ed0df03124 | rescue/cachyos/c-perf | SUPERSEDED | perf(threads): page a thread's history instead of sending it in one snapshot | main "perf(web): page a thread's history backwards instead of opening all of it" | abandon |
| wwtxopxprvtq | 3799c4179f | keep/orphan-wwtxopxp | SUPERSEDED | refactor(drop): publish a delivered drop as a neutral notification kind | neutral notification kinds landed per plugin (main d2f51a1b4, 85131a76e) | abandon |
| plmwrtrqupom | 9c6d67497a | keep/orphan-plmwrtrq | SUPERSEDED | fix(cli): say which shared server also serves the home, and how to stop it | orphan 11-28 CLI fix stack; equivalents on main 229b23631, 18c59657c, 2d68263f7, 67d581ac2 | abandon |
| muuloulouqlx | 65cc6fa024 | rescue/m1/zw6-zero-warnings | SUPERSEDED | refactor(plugins): look outcomes up, decode JSON through the schema, die with a message | zero-warnings sweep; main lint caps rewritten since (e.g. "turn every warning-free rule into an error and lower both caps") | abandon |
| qmvnsszylrks | f054a7c95b | rescue/m1/zw4-zero-warnings | SUPERSEDED | test(integration-queue): seed queued rows at a fixed instant | head reverse-applies; 4 sweep commits below superseded by main lint cleanups | abandon |
| mnrksznqwosv | fc7dd03edf | rescue/emi/m4-mao | SUPERSEDED | fix(cli): name the plugin that owns a disabled command, not just the word | main 463e08a55 "name the disabled or broken plugin a refused command belongs to" | abandon |
| rsxsxmqutvom | 0330781fc3 | rescue/emi/gm13-artifacts-pin | SUPERSEDED | test(runtime): prove a URL artifact source dials the approved address | main 068628994 "dial the address the URL guard approved" + 5b6844f07 | abandon |
| lnmoqrqozuvn | 76838de76d | rescue/emi/gm12-transport-pin | SUPERSEDED | test(transport): prove a remote call keeps the generation it pinned | main 5c84a6da "prove a remote call's pin reaches the kernel" (packages/transport/test/remote-pin.test.ts) | abandon |
| yrmxuyuvympu | ccda18a22a | rescue/emi/emi-a4b | SUPERSEDED | docs(plans): record the URL-state inventory, its four ports and the deferrals | main plans/work/url-state.md has the inventory; URL ports landed as other commits | abandon |
| ntrtvwnskoor | 873f5ec433 | rescue/emi/e0-ternary | SUPERSEDED | chore(lint): lower the ratchet caps the refactors brought down | lint caps rewritten on main | abandon |
| wpyyrzzpnwzx | 7ca4f887b6 | rescue/emi/e0-params2 | SUPERSEDED | refactor(federation): sign a body the wire already typed as JSON | head content on main; 16 e0 sweep commits below superseded | abandon |
| zyxrlpyrovqr | 1f248c60c0 | rescue/emi/dogfood-a2x-target | SUPERSEDED | fix(cli): answer a group whose plugin is off instead of advertising it | main "fix(cli): name the off ai-accounts plugin below its own accounts group" | abandon |
| xlsozkrmtylu | 49a00c804b | rescue-zw3-zero-warnings | SUPERSEDED | refactor(backlog, fleet, dsh-compat): return early instead of cascading three ternaries | main "replace deeply nested ternaries" cleanups; files changed since | abandon |
| tosowswwslso | 50847b7b55 | gt8-ask-to-join | SUPERSEDED | feat(team): ask to join; an admin decides | join requests moved to plugins/members (main requests.ts, team plugin.ts:291) | abandon |
| ztqylrtttxsw | 7923970823 | gt10-ask-to-steer | SUPERSEDED | feat(team): ask to steer a teammate's thread, time-boxed | main fa8c5c186 "a steer ask is a request" | abandon |
| usryolxomlxw | a42af727a6 | gm22-imports-trust | SUPERSEDED | docs(instructions): document the trust gate on outside imports | main instructions has externalImports trust floor (plugins/instructions/src/plugin.ts:22-27) | abandon |
| orxysxrlpzpn | 80a63c05f4 | gm15-toolchain-floor | SUPERSEDED | feat(doctor): let a project raise the toolchain floor | main "feat(doctor): read the floors a project's package.json raises" | abandon |
| zxnstsmpxsvx | 9f60f30bdd | p5-tui-startup | SUPERSEDED | perf(cli): draw `mao tui`'s first frame before anything it waits for | main 49fd390f2 "paint mao tui's first frame before it picks a runtime" | abandon |
| ytytkzupyrys | 161f26a2ec | gm18-kernel-bench | SUPERSEDED | docs(kernel): record ns/call on x86_64 Linux under Node and bun | main kernel README has the Ryzen/Linux column (packages/kernel/README.md:279) | abandon |
| ttzvysntzltt | 387ce68a17 | gm11-lsp-lifecycle | SUPERSEDED | test(code-intel): prove the rename refusal on the real TypeScript native server | main 83009c63d "a rename does send prepareRename, and a test proves the range" | abandon |
| pxqvrpoowyzu | 66db4d79d5 | gm8-update-kinds | SUPERSEDED | test(ai-accounts): prove the Homebrew and standalone update kinds on fake prefixes | main 2773a59e7 "upgrade a Homebrew copy through brew" + harness-update-kinds.test.ts | abandon |
| qszursrwzyny | 6b862cf34e | rescue/m1/p5-tui-startup | SUPERSEDED | perf(cli): draw `mao tui`'s first frame before anything it waits for | main 49fd390f2 | abandon |
| royyltpxrzsm | c4ccb05093 | rescue/emi/fix-f5-web-quality-session | SUPERSEDED | docs(skill): record the 2026-11-29 web session in the session log | main 9774eb579 (Settings close button) ; `?` binding reworked since | abandon |
| nrvmuwztnxkn | 9b9d6d7f9d | rescue/emi/fix-gf4-tui-fleet-landing | SUPERSEDED | test(tui): re-record the slash list, one row longer with /fleet | main "re-record the slash list with the plugin screens that landed" | abandon |
| upkvslzxqstq | f4a92e952d | - | SUPERSEDED | docs(thread-notify): document the listing and the mute switch | main 1e6643ac7 "list a thread's subscriptions, and mute one" | abandon |
| zsksytlplwnk | e7b11be7a9 | - | SUPERSEDED | docs(skill): record the 2026-11-29 web session in the session log | copy of c4ccb050 | abandon |
| oxnmykvwpmun | 79bb737483 | keep/orphan-oxnmykvw,lint/zero-warnings | SUPERSEDED | chore(lint): every warning rule is an error and both caps are empty | zero-warnings 72-commit stack; main "turn every warning-free rule into an error and lower both caps" | abandon |
| oxnmykvwpmun | 22ad9722d6 | keep/orphan-oxnmykvw,lint/zero-warnings | SUPERSEDED | chore(lint): every warning rule is an error and both caps are empty | divergent copy of 79bb7374 | abandon |
| xkpxmwvt | 8d143a0ef9 | gm21-guide-v2 | SUPERSEDED | docs(guide): teach the plugin UI API v2 in §4b, with v1 as transitional | main 933f520abf "only the plugin UI API v2 exists; Foldkit is history" (row teaches v1 as transitional) | abandon |
| zsoxqsspwkqu | 59feb4f97b | rescue/m1/fix-gv38-gh-recorded | SUPERSEDED | fix(verification): register GitHub periodic checks | main "fix(verification): run the gh checks in the periodic suite" | abandon |
| sltkurqkskvp | 0a8e2d1c44 | rescue/emi/q35-mao | SUPERSEDED | feat(cli): restart the managed serve unit after an update | main "feat(cli): drain, then restart the managed service an update replaced" | abandon |
| ruzyvryknrks | 83da74665c | rescue/emi/gz20-knip-five | SUPERSEDED | chore(knip): record five plugin export caps at zero | knip caps rewritten on main since (tooling/knip/caps.json) | abandon |
| kkntolsuqsuk | 55d9de1469 | rescue/emi/gv48-web-proofs | SUPERSEDED | test(webmcp): run the MCP-B polyfill on a browser without WebMCP | main be8c719ad "the MCP-B polyfill runs in a browser test" (apps/web/test/page-actions.system.test.ts) | abandon |
| sxsukwnzoyvk | ea5e7a3fa3 | rescue/emi/gu9-9-phone-tab-overflow | SUPERSEDED | feat(docklayout): show a phone that more panels are open, and list them | main "feat(docklayout): a phone's More panels button lists every open panel" | abandon |
| uszvryozwlzw | 58453e12a7 | rescue/emi/gu21-trigger-steps | SUPERSEDED | feat(triggers): say which step a retried fire skipped, and when it ran | main "feat(triggers): say in the history which steps a retry skipped" | abandon |
| psmykrvyyrmt | 15db7eb490 | rescue/emi/gp14-benches | SUPERSEDED | docs(bench): the three speed claims' results beside their scripts | main 2b55dbf30 + 6d15e066c (bench results beside scripts) | abandon |
| lqkpummtvyqs | e38d0ce3a4 | rescue/emi/fix-q2-cli | SUPERSEDED | fix(tui): the REPL's own verb keeps the default a plugin screen would take | apps/tui/test/input.test.ts already asserts `tr` puts /tree first and passes on main without this change | abandon |
| otkuwvomoomm | 833947f0ef | rescue/emi/fix-gw13-cli-render | SUPERSEDED | fix(composition): review the imports mentions and the artifact route reach | tooling/composition/allow.json rewritten on main since | abandon |
| vrmyqtxpuoxt | 56bab7eacf | rescue/emi/fix-gq6-plan-steps | SUPERSEDED | test(plans): follow the plan.run description and the budgets engine in the recordings | main "test(cli): record the plan.run description in the runs kinds baseline" | abandon |
| rusxnxwqzmnk | 89a930fa1d | rescue/emi/fix-ga24-instructions-reasons | SUPERSEDED | perf(web): fetch the island table when a plugin UI is drawn | main "perf(web): load the plugin island table with the first island opened" | abandon |
| komprnnqluzn | ddc72f7887 | rescue/emi/fix-gw21-builtin-entries | SUPERSEDED | fix(drop): keep only the exports its readers import from the package root | main "refactor(drop): keep only the root exports something imports" | abandon |
| yzuxomzryzvt | 09b1dfdbee | - | SUPERSEDED | refactor(cli): ask for a tool by id instead of importing its catalog operation | main cdfbf3e8b "restore the generated tools command" | abandon |
| pnnoyovytwpo | 2b555e54fc | gb21-default-interface | SUPERSEDED | test(verification): prove bare mao follows cli.defaultInterface on a real pty | main apps/cli/test/default-interface-pty.system.test.ts ("prove bare mao follows cli.defaultInterface on a real terminal") | abandon |
| vynlmoqpqnzr | 8fdda6f146 | gb28-dogfood-policies-bench | SUPERSEDED | docs(plans): record the B28 dogfood session on the policies per-call bench | its bench superseded by main 62c0b89ca "time the guard, the span and the PRAGMA on a no-op call" | abandon |
| vssvyrsryysw | 7f462bcf16 | - | SUPERSEDED | feat(observability): expose analytics.operations as mao, tool and MCP, with its recording | main a11972199 "offer the per-operation analytics on the CLI, the agent and MCP" | abandon |
| uovnwqvlnllt | c4cab33e0e | gv21-find-folded | SUPERSEDED | test(transcript-find): prove find cannot reach a folded tool payload (red) | main edaf4bf6f + transcript-find.test.ts "matches a loaded payload while its card is folded" | abandon |
| uuwkvlltxzsn | 26ce5bfe10 | gu29-dogfood-scheduler-bench | SUPERSEDED | bench(agent-loop): measure a batched ten-read tool step on real files | main 6a619dd83 "measure a batched read-only tool step" | abandon |
| zrzrnprryszs | 1f8d401889 | gu22-trigger-vcs | SUPERSEDED | docs(triggers): list the vcs source and its proof | main triggers has the `vcs.ref` source (plugins/triggers/src/sources/commands.ts:341) | abandon |
| tukwwrzmrvmv | 0c786b3d15 | - | SUPERSEDED | docs(plans): record the dogfood P28 session on the agent-then-human route | main dogfood-p28.md + "prove agent-then-human parks an accept for a person" | abandon |
| vutkuvtqpzyv | 32a44b18c1 | rescue/m1/gp22-scene-frame | SUPERSEDED | chore(web): re-capture the nine phone scene PNGs as their islands | main "re-record the nine phone scene captures to their islands" | abandon |
| lorlxvnourzm | 066cbf79ef | rescue/emi/gp19-old-worker | SUPERSEDED | test(fleet): prove the coordinator refuses a stream to an old worker | main "prove the coordinator refuses a stream to a worker without `streams`" | abandon |
| ullssvomomns | 7ca40515a5 | gd11-git | SUPERSEDED | fix(fleet): show the upgrade step, not a token refresh, on incompatible enrollment | main ef2f285e6 "enforce hard architecture at admission and expose repository inventory" holds the repository keys and the upgrade hint (plugins/fleet/src/protocol.ts:19-28); duplicate conflicted there | abandon |
| ozvklsvmppzs | c4e5c940fa | gc2-carry-redact | SUPERSEDED | fix(federation): redact a thread move under the same rules as peer traffic | main 21794a656 "docs(federation): a move redacts what it carries" and 28ad02947 | abandon |
| lopvxullqtnl | 25c45d2757 | - | SUPERSEDED | test(tui): fold runs stamps and durations without moving the frame | main 149af7cf8 "keep the border column when folding durations in /runs frames" | abandon |
