# dshfiles data migration (backlog b:kj24)

Status: `done` 2026-12-16. Source: the DSH installation under `~/.dsh` (`plugins/memory/memory.db`,
`plugins/backlog/backlog.db`, `plugins/usage/usage.db`, `storages/session_projcache/sessions`, and the project
skills in `~/dev/dshfiles/.agents/skills`). Everything was read read-only; imported rows went through the
operations (`memory.note`, `usage.import`, `backlog.import`, `sessions.enable` + `sessions.index`).
Rows that predate the rename are written `the old-name` for the project that was renamed to NOTREcode, to keep the repository name guard quiet.

## Summary

| Kind | Source | Result |
| --- | --- | --- |
| Memories | 167 DSH notes (133 active) | 9 migrated in this pass through `memory.note` (per-note table below), 35 already represented by an existing NOTREcode note (an earlier migration or a match), 123 skipped (superseded/invalid in DSH or dshfiles-only history) |
| Skills | 16 dshfiles project skills | 1 ported (`afk-thread-supervision`), 9 covered by existing NOTREcode or shared skills, 6 skipped |
| Usage | `~/.dsh/plugins/usage/usage.db` (693,801 requests) | 692,592 imported through `usage.import` (the other 1,209 recorded no tokens); 0 skipped, rerun imports 0; cost 20,479,922,662 micros from DSH list-price bands; 2026-10-02 to 2026-12-15 |
| Backlog | 686 DSH backlog items (479 done, 150 todo, 32 dropped, 16 inbox, 9 doing) | all 686 imported through `backlog.import` with their status, priority, tags, dates and URL links (per-item `b:<id>` table below); rerun imports 0 |
| Sessions | 6,297 files under `storages/session_projcache/sessions` | `sessions.enable dsh` (already on, re-applied) + `sessions.index --source dsh`: 2,099 scanned, 8 indexed, 1,320 unchanged, 0 failed; index now holds 1,328 DSH sessions; migration 003 dropped stale `the old-name` source rows |

## Code and docs that carried the migration

1. `feat(observability): usage.import from a DSH usage database` — `usage.import` operation, migration `009_usage_import_key`, DSH reader, tests.
2. `feat(backlog): backlog.import from a DSH backlog database` — `backlog.import` operation, migration `003-backlog-import-keys`, DSH reader, tests.
3. `fix(sessions): drop sources the archive no longer knows on migration` — migration `003-sessions-known-sources` + regression test.
4. `docs(skills): port afk-thread-supervision from dshfiles` — the one skill ported, plus its AGENTS.md index line.

## Memories: each DSH note

| DSH id | Project | DSH scope | Category | Valid | Text (truncated) | Destination | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | dshfiles | repo | project | 1 | jj workspace preparation: For isolated jj workspaces in this project, never run setup duri | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 2 | dshfiles | repo | feedback | 1 | User distinguishes owning JJ repositories/projects from individual JJ workspaces: memory o | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 3 | dshfiles | repo | project | 1 | Decided 2026-10-16: do not build an owned DSH plugin wrapping Agentation (PolyForm Shield  | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 4 | dshfiles | repo | project | 1 | DSH constraint (verified 2026-10-16): a plugin cannot inspect cross-origin page content. T | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 5 | dshfiles | repo | project | 1 | DSH 0.2.0-rc.2 rejects `dsh plugin add` when any peerDependencies key named @deepseek-ai/d | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 6 | dshfiles | path:plugins/@dshfiles/jj-integration | project | 1 | When auto-integration scope is `all`, every newly created thread in a JJ project should de | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 7 | dshfiles | repo | feedback | 1 | The Jujutsu composer context chip must show the owning DSH project title first (for exampl | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 8 | dshfiles | repo | project | 1 | For native DSH UI fixes, the chosen approach is to fork the upstream native plugin/UI into | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 9 | dshfiles | path:plugins/@dshfiles/thread-sidebar | feedback | 1 | The user expects semantic thread attention state—especially Turn finished/unread acknowled | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 10 | dshfiles | repo | project | 1 | dshfiles browser journeys must run on a quiet machine: with several DSH threads active (lo | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 11 | dshfiles | repo | project | 1 | Conversation-header policy (landed 2026-10-16): the header keeps thread state only. jj-int | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 12 | dshfiles | repo | reference | 1 | Slot cells shadow by `priority` (lower renders; same id + same priority throws). jj-integr | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 13 | dshfiles | path:plugins/@dshfiles | reference | 1 | `conversation.chat.turnTail` renders once per completed Turn, so any thread-level notice c | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 14 | dshfiles | repo | feedback | 1 | User explicitly prefers independent repository/runtime/plan research over questions that e | n:db8065dd-9eb2-47e6-82c6-bb133ce3d4f5 | already migrated (similarity 1.00) |
| 15 | dshfiles | repo | project | 0 | User chose to keep the remote Linux release gate open and not deploy to either candidate h | — | forgotten in DSH |
| 16 | dshfiles | repo | project | 1 | `dshx checkout sync` can report `up-to-date` while the default checkout (~/dev/dshfiles, t | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 17 | dshfiles | path:plugins/@dshfiles/rich-composer | feedback | 1 | For native Conversation/workspace behavior in this repository, check the owned @dshfiles/r | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 18 | dshfiles | repo | feedback | 1 | User wants user-visible behavior documented in the repo in plain terms (short sentences, n | n:7dd3278e-2812-409b-8db1-ca1b88a3cf9f | already migrated (similarity 1.00) |
| 19 | dshfiles | repo | project | 1 | Repo-wide `pnpm --dir plugins run test` fails on @dshfiles/jj-integration's "origin bookma | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 20 | dshfiles | repo | project | 0 | 2026-10-17 linearization of dshfiles: `main@origin..main` was rebuilt into one 257-revisio | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 21 | dshfiles | repo | project | 0 | 2026-10-17 linearization of dshfiles: `main@origin..main` was rebuilt into one conflict-fr | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 22 | dshfiles | repo | project | 0 | dshfiles 2026-10-17 linearization: main@origin..main is one boot-green line (`jj:nvomnrzm` | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 23 | dshfiles | repo | project | 0 | dshfiles 2026-10-17: `main@origin..main` is one boot-green line of 358 revisions (main `jj | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 24 | dshfiles | repo | project | 0 | dshfiles 2026-10-17: `main` = `jj:ztnkyvsq` (211 revisions, 1 head, 0 conflicts; the earli | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 25 | dshfiles | repo | project | 1 | dshfiles 2026-10-17: linearization COMPLETE. `main` = `jj:yqxtlkrr` (7bcd503c); `main@orig | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 26 | dshfiles | global | project | 1 | On this workstation `jj` lives at ~/.nix-profile/bin/jj but is not on the PATH the agent s | n:43befc05-4866-4e78-98ef-ab8cfa120232 | already migrated (similarity 1.00) |
| 27 | dshfiles | path:plugins/@dshfiles/thread-sidebar | project | 1 | In @dshfiles/thread-sidebar, adding a property to the `inject` object of the `sidebar.work | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 28 | dshfiles | repo | project | 1 | 72h thread time-sink measurement (2026-10-18, 423 session logs / 89k tool calls): root thr | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 29 | dshfiles | repo | project | 1 | Repository-wide performance audit plan lives at plans/performance-optimization/ (README ma | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 30 | dshfiles | repo | project | 1 | Benchmarked 2026-10-18: compiling dshfiles scripts/ with `bun build --compile` saves only  | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 31 | dshfiles | repo | project | 1 | dshfiles script-invocation costs (medians, 2026-10-18, Node 22.23): `pnpm run check:diff`  | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 32 | dshfiles | path:plugins/@dshfiles/thread-sidebar | project | 0 | In a full `node --run check:e2e thread-sidebar` run, the timing-sensitive journeys thread- | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 33 | dshfiles | repo | project | 1 | dshfiles jj cleanup: `jj_thread_discard` (plugin Remove) refuses any workspace whose @ sit | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 34 | dshfiles | path:plugins/@dshfiles/thread-sidebar | project | 0 | A full `node --run check:e2e thread-sidebar` run in this (loaded) workspace is flaky: thre | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 35 | dshfiles | path:plugins/@dshfiles/jj-integration | project | 0 | `removeFinishedThreads` (default on) discards a thread workspace whose sessions are archiv | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 36 | dshfiles | repo | project | 1 | dshfiles hazard (2026-10-18): with many agents active, unlanded revisions above `main` are | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 37 | dshfiles | repo | project | 1 | Thread workspaces here are rewritten by other agents' jj-integration automation while a se | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 38 | dshfiles | repo | project | 1 | The live dshfiles profile still has three orphaned subagent sessions (587b5009…, 98a8b4eb… | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 39 | dshfiles | repo | project | 1 | While other agents run history surgery (jj-linearize, squashes, reconciles) in this repo,  | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 40 | dshfiles | path:plugins/@dshfiles/jj-integration | project | 1 | `removeFinishedThreads` (default on) discards a thread workspace when the thread counts as | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 41 | dshfiles | repo | project | 1 | DSH e2e/scratch profiles (dshx dev, bootPluginProfile) render the NATIVE settings shell un | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 42 | dshfiles | repo | feedback | 1 | On the performance-optimization work (2026-10-18), the user chose to freeze JJ topology: k | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 43 | dshfiles | path:plugins/@dshfiles/thread-sidebar | project | 1 | DSH's Session Controller `projectList` rebuilds every `SessionSummary` object on each list | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 44 | dshfiles | repo | feedback | 1 | `node --run <script> <arg>` silently drops the argument (verified: argv comes back empty), | — | already encoded in NOTREcode AGENTS.md toolchain rule (node --run drops bare arguments) |
| 45 | dshfiles | repo | feedback | 1 | Never run `jj op restore` in this repo: it reverts every operation after the target, inclu | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 46 | dshfiles | repo | reference | 1 | Live DSH performance audit method + findings: plans/performance-optimization/evidence/live | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 47 | dshfiles | path:plugins/@dshfiles/thread-sidebar | project | 0 | The user wants to hide the Archive hover action and instead rely on settled threads being  | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 48 | dshfiles | repo | project | 1 | thread-sidebar keeps TWO separate automatic policies on purpose: auto-settle (idle or reba | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 49 | dshfiles | repo | project | 1 | When landing a thread's revision into main from a throwaway JJ workspace, rebase only that | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 50 | dshfiles | repo | project | 1 | On main (2026-10-19, main tip ~klqtkurw/26ad557a) the main-tabs e2e journeys `main-tabs.ne | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 51 | dshfiles | repo | project | 1 | Thread workspaces share dependencies through tracked node_modules symlinks pointing at the | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 52 | dshfiles | path:plugins/@dshfiles/thread-sidebar | project | 1 | The user wants to hide the Archive hover action and rely on settled threads auto-archiving | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 53 | dshfiles | repo | project | 1 | On main (2026-10-19) `pnpm --dir tooling/dshx/packages/dshx test` fails one pre-existing t | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 54 | dshfiles | path:plugins/@dshfiles/thread-sidebar | project | 1 | A full thread-sidebar e2e run in this (loaded) workspace is flaky: thread-mute, turn-finis | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 55 | dshfiles | repo | project | 1 | Measured on the live web profile (906 sessions, 2026-10-19): /api/session/list returns ~2  | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 56 | dshfiles | repo | project | 1 | `dshx checkout sync` can print "synced" while moving nothing: concurrent jj ops make it re | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 57 | dshfiles | repo | feedback | 1 | Never `jj abandon` a revision from a scratch workspace unless you have checked it is NOT a | n:5d8c5210-0525-4f64-a7dc-10e4b31bb07f | already migrated (similarity 1.00) |
| 58 | dshfiles | global | feedback | 1 | Correction: a session CAN seed or steer another thread's first turn — `node tooling/dshx/p | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 59 | dshfiles | path:plugins/@dshfiles/workbench | project | 1 | Dockview 8.5.1's layout-edge/root drop target refuses a PanelTransfer whose viewId belongs | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 60 | dshfiles | path:plugins/@dshfiles/jj-integration | project | 1 | The post-integration notice never writes settled status itself: thread-sidebar owns it, so | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 61 | welii | repo | project | 0 | Thread welii-threads/thread-04be0d (271 revs) duplicates content already on main@origin (E | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 62 | dshfiles | path:plugins/@dshfiles/multi-host | project | 1 | m1-perso is a registered DSH multi-host SSH host (runtime d093d2e6, remote home /Users/ast | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 63 | dshfiles | repo | project | 0 | Client provider plugins (chat, rich-composer) lose their uiSession standard hooks for a mo | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 64 | dshfiles | global | project | 1 | The welii project (~/dev/welii) is a team repo whose main is protected: landing works only | n:daafcb38-3648-4863-a4ac-c23458286365 | already migrated (similarity 1.00) |
| 65 | dshfiles | path:plugins/@dshfiles/backlog | feedback | 1 | Backlog voice input should use the native DSH voice-input bundle (Host speechToText/SenseV | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 66 | dshfiles | repo | project | 1 | A client provider plugin loses its uiSession standard hooks for a moment while HMR imports | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 67 | dshfiles | repo | project | 1 | On this machine git is 2.39.5 and jj 0.46 needs git >= 2.42 for colocated repos, so `jj wo | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 68 | dshfiles | path:plugins/@dshfiles | project | 1 | The plugin packages must form an acyclic dependency graph: pnpm fails with ERR_PNPM_TASK_C | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 69 | dshfiles | repo | project | 1 | A DSH jj thread workspace can be replaced while a thread is still working: unlanded revisi | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 70 | dshfiles | repo | feedback | 1 | For history-shape work in dshfiles, do not pause jj-integration's auto-integration (`scope | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 71 | welii | repo | project | 1 | After rebasing cursor/agent-harness-plan-fb61 onto main, verify with `git merge-tree --wri | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 72 | welii | repo | feedback | 1 | Final checks: run the tests relevant to what changed (the affected packages' related test  | n:a1d3ec8c-f984-4196-8d0c-49c4ff928139 | already migrated (similarity 1.00) |
| 73 | welii | repo | feedback | 1 | Never edit or back-date migrations already on main; fix a schema problem with a new genera | n:9621bc9d-b32b-4319-acdf-58ef7ce46c90 | already migrated (similarity 1.00) |
| 74 | welii | global | user | 1 | The user doesn't mind adding dependencies, as many as needed, as long as each one signific | n:f4ac8195-303a-46b3-b55c-7419578ff5cb | already migrated (similarity 1.00) |
| 75 | dshfiles | repo | feedback | 1 | When a workflow needs shell choreography to work around a missing tool (e.g. thread_create | n:6a7b21d2-6b85-4011-a1ae-8f45a0c05ea9 | migrated in this pass |
| 76 | dshfiles | repo | project | 0 | Backlog item closure stays a judgement call: a thread's turn ending (settled/done) does no | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 77 | dshfiles | repo | project | 0 | Backlog item closure stays a judgement call: a thread's turn ending (settled/done) does no | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 78 | welii | repo | feedback | 1 | Don't run the full ERP Playwright e2e suite (too slow); run only the features touched by t | n:f3cb98c2-ace9-4501-864b-fbede13e070a | already migrated (similarity 1.00) |
| 79 | dshfiles | repo | project | 1 | Backlog item closure stays a judgement call: a thread's turn ending (settled/done) does no | — | already covered by NOTREcode backlog done rule (human or attributed done only) |
| 80 | dshfiles | repo | feedback | 1 | In a jj thread workspace, once its revision has landed on main, run `jj new main` before e | n:9c1e3869-875a-4fb1-a66f-934676119c68 | already migrated (similarity 1.00) |
| 81 | dshfiles | repo | project | 1 | Don't run the full Playwright e2e suite (too slow); run only the features touched by the c | n:f3cb98c2-ace9-4501-864b-fbede13e070a | already migrated (similarity 0.99) |
| 82 | dshfiles | path:plugins/@dshfiles/multi-host | project | 1 | Remote threads open as real local threads through `@dshfiles/session-source-port`: session | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 83 | dshfiles | repo | feedback | 1 | Across DSH secret-reference inputs, the user prefers a password-manager-style flow: masked | n:eb28a6ef-ab89-4eb1-ba75-958cd6f440ed | migrated in this pass |
| 84 | dshfiles | path:plugins/@dshfiles/jj-integration | project | 1 | jj_thread_rebase refuses with “Could not verify whether this workspace is idle” when a thr | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 85 | dshfiles | path:plugins/@dshfiles/ai-accounts | project | 1 | "claude exited with 143" and subagents dying with no closing message came from the Claude  | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 86 | dshfiles | repo | feedback | 1 | @ completion in every composer must follow openai/codex's completion_target.rs (whitespace | — | dshfiles UI rule (React composer follow openai/codex completion_target.rs); NOTREcode has its own composer |
| 87 | dshfiles | repo | project | 1 | Cross-view focus in a thread uses DSH's native Conversation View request: every `conversat | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 88 | dshfiles | repo | project | 1 | ~/dev/dshfiles is the shared default checkout (and the checkout the live DSH runs from): a | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 89 | dshfiles | repo | reference | 1 | The "rtk gain" / "readbro stats" the user references in b:44: readbro lived in nixfiles (l | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 90 | dshfiles | path:.agents/skills/afk-thread-supervision | feedback | 1 | During AFK supervision, trust each thread’s latest successful validation evidence when it  | — | now encoded in the migrated .agents/skills/afk-thread-supervision skill |
| 91 | dshfiles | global | feedback | 1 | When I explicitly ask an agent to stop, cancel, or hand off a task with an active goal, pa | n:8700dc9f-513b-4740-9747-059766836add | already migrated (similarity 1.00) |
| 92 | dshfiles | repo | feedback | 1 | Port probing: an occupied loopback port can answer 404 (a browser or proxy that ignores th | — | dshfiles launcher history (port probe race); NOTREcode portals/launcher bind their own ports |
| 93 | dshfiles | global | feedback | 1 | The user grants standing authorization for bounded, read-only debugger/inspector attachmen | n:b627701e-b6a2-4c40-9376-5ad3262130bc | already migrated (similarity 0.91) |
| 94 | dshfiles | repo | project | 1 | Phase 2 zod→Effect Schema: byte-identical emission needs Schema.Struct plus a strictStanda | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 95 | dshfiles | repo | project | 1 | Markdown ```diff fences rendered uncoloured in the DSH transcript: shiki's css-variables t | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 96 | dshfiles | plugins/@dshfiles/thread-sidebar | project | 1 | Remote thread rows in thread-sidebar carry only verbs this sidebar owns (settle, park, sec | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 97 | dshfiles | path:plugins/@dshfiles/backlog | project | 1 | Backlog read paths measured fast (2026-11-08): list/ready/referencing/shipped are 0.2–1.2m | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 98 | dshfiles | repo | feedback | 1 | For storage batching, the user wants exceptional recovery handling only when a real-world  | n:f16017db-a0fe-4b65-8fdd-02743569aff9 | already migrated (similarity 1.00) |
| 99 | dshfiles | global | feedback | 0 | Never create a public GitHub discussion, issue, PR, comment or any other public post unles | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 100 | dshfiles | repo | feedback | 1 | Backlog "Needs you" blocked flags set when a thread stops are noise: none of the 12 blocke | — | dshfiles-era backlog attention noise; NOTREcode backlog flags failed runs itself and reconciles claims |
| 101 | dshfiles | repo | project | 0 | dshmarket (the adopted plugin catalog) registers its UI as settings.section id `market` pl | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 102 | dshfiles | repo | project | 1 | dshmarket (the adopted plugin catalog) registers its UI as settings.section id `market` pl | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 103 | dshfiles | global | user | 0 | Prefers ordered lists (1., 2., 3.) over bullets in replies, plans and docs whenever items  | n:c54039f0-0718-406c-8b13-6f1011afb457 | already migrated (similarity 0.74) |
| 104 | dshfiles | global | user | 1 | Prefers ordered lists (1., 2., 3.) over bullets in replies, plans, docs and issues wheneve | n:c54039f0-0718-406c-8b13-6f1011afb457 | migrated in this pass |
| 105 | dshfiles | repo | feedback | 1 | Panel instances should keep presentation state independent, so users can show different vi | — | already encoded in NOTREcode AGENTS.md web UI rule 7 (independent panel state) |
| 106 | dshfiles | repo | project | 1 | Typing in an "Own workspace" New chat draft materializes the thread and its JJ thread work | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 107 | home-infra | repo | project | 1 | Tailnet ACL source of truth is tailnet/policy.hujson (default-deny, hosts matched by Tails | n:8a274794-4db1-48d8-98b4-4279047b7f51 | already migrated (similarity 1.00) |
| 108 | the old-name | global | feedback | 1 | Quota policy: when a Claude weekly reset is near, spend Claude (Opus) on subagents first a | — | superseded by the 2026-12-12/13 model routing notes (DSH 164, 166, 167, migrated) |
| 109 | the old-name | repo | project | 1 | the old-name requirements stated 2026-11-24: ai-accounts must handle subscriptions (multi accou | n:cdb36eff-ecd6-484a-a724-ee6cee71d5e9 | already migrated (similarity 1.00) |
| 110 | dshfiles | repo | project | 1 | Global secret aliases (~/.config/secret/config.json) are symlinked to nixfiles assets/secr | n:299995fc-fa55-4b80-b670-889da8f04926 | migrated in this pass |
| 111 | dshfiles | global | feedback | 1 | Never create a public GitHub discussion, issue, PR or comment unless the user explicitly a | n:bb69ae97-f64b-4f4c-a857-67b6ede15158 | already migrated (similarity 1.00) |
| 112 | dshfiles | repo | project | 0 | secret-cli (github.com/astahmer/secret-cli) now ships 2.1.1 with an audit log, `secret mcp | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 113 | dshfiles | repo | project | 0 | secret-cli is at 2.1.3 (concurrent MCP server; 2.1.2 fixed the universal formula): nixfile | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 114 | dshfiles | repo | project | 0 | secret-cli is at 2.2.0: backends are Bitwarden, 1Password (op:// references via op read/op | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 115 | the old-name | global | feedback | 1 | Subagent routes come from DSH settings namespace `subagent-model-selection-settings.allowe | — | dshfiles-only setting (DSH subagent allowedModels namespace) |
| 116 | the old-name | global | feedback | 1 | For long autonomous goals the user wants work to continue until quotas are actually exhaus | n:068c1248-676d-48cf-ae66-76ef14eb95e8 | migrated in this pass |
| 117 | the old-name | global | feedback | 1 | On remote machines used for the old-name trials (e.g. CachyOS astahmer@cachyos-x8664-alex over  | n:2c9cacf1-6e32-41d1-9088-b23092aa7735 | already migrated (similarity 1.00) |
| 118 | dshfiles | repo | project | 0 | secret-cli 2.3.1 ships: per-alias backends (bitwarden / 1password / keychain), `secret gen | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 119 | dshfiles | repo | project | 0 | secret-cli 2.5.0 + SecretBar 0.3.0: `env`/`run` refuse expired aliases (--allow-expired ov | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 120 | dshfiles | repo | project | 0 | secret-cli 2.6.0 + SecretBar 0.3.1: `doctor`/`check` resolve each alias through its own ba | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 121 | dshfiles | repo | project | 1 | secret-cli 2.7.0 ships a flake (`nix run github:astahmer/secret-cli -- status`, packages s | — | dshfiles/nixfiles release history (secret-cli 2.7.0); not a NOTREcode note |
| 122 | the old-name | repo | project | 1 | A new plugin chunk cannot leave its builtin line to the lead: knip fails on an unreference | n:718686f6-d664-49d8-b2cf-9b13ff806752 | already migrated (similarity 1.00) |
| 123 | the old-name | repo | feedback | 0 | Subagent routing (user 2026-11-26): prefer Codex GPT-6.1 Terra (codex-alex2, codex-emialex | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 124 | the old-name | repo | feedback | 0 | Subagent routing (user 2026-11-26): prefer Codex GPT-6.1 Terra (codex-alex2, codex-emialex | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 125 | the old-name | repo | feedback | 0 | Subagent routing (user 2026-11-27): use the Codex (codex-alex2, codex-emialex) and GitHub  | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 126 | the old-name | repo | feedback | 0 | Subagent routing priority (user 2026-11-27): 1. Codex (codex-alex2, codex-emialex; GPT-6.2 | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 127 | the old-name | repo | feedback | 0 | Subagent routing priority (user 2026-11-27): 1. Codex (codex-alex2, codex-emialex; GPT-6.2 | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 128 | the old-name | repo | feedback | 0 | Subagent routing priority (user 2026-11-27): 1. Codex (codex-alex2, codex-emialex) with GP | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 129 | the old-name | repo | feedback | 0 | Subagent routing priority (user 2026-11-27): 1. Codex (codex-alex2, codex-emialex). Use GP | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 130 | the old-name | repo | project | 1 | the old-name's acceptance suite (acceptance/test/*.ts, 13 files) failed only on runner slowness | n:9e691a59-a455-4df2-9ff9-b9036b0665ce | already migrated (similarity 0.85) |
| 131 | the old-name | agent:x-ci-sengi | feedback | 1 | Acceptance/system tests can be red locally for environment reasons CI does not share: a st | n:fe07ad16-d0ef-4a4e-a74b-404094850316 | already migrated (similarity 1.00) |
| 132 | the old-name | repo | feedback | 1 | Threads started with thread_create/thread_prompt send the lead no completion notice. On 20 | — | obsolete DSH workaround (manual sweep of ~/.dsh session logs); NOTREcode thread notifications cover it |
| 133 | the old-name | repo | feedback | 0 | Subagent routing priority (user 2026-11-27): 1. Codex (codex-alex2, codex-emialex) with GP | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 134 | the old-name | repo | feedback | 1 | Subagent routing (user 2026-11-27): never use GPT-6.2 Sol (3 Sol agents emptied a Codex 5- | — | superseded by the 2026-12-12/13 model routing notes (DSH 164, 166, 167, migrated) |
| 135 | the old-name | repo | feedback | 1 | Subagent routing (user 2026-11-27): never use GPT-6.2 Sol (3 agents emptied a Codex 5h ses | — | superseded by the 2026-12-12/13 model routing notes (DSH 164, 166, 167, migrated) |
| 136 | the old-name | repo | feedback | 1 | Run real-user quality sessions (CLI, web, TUI, remote; macOS + CachyOS) not on a fixed sch | — | duplicate of DSH 137 (already migrated as n:78a8803f) |
| 137 | the old-name | repo | feedback | 1 | Run real-user quality sessions (CLI, web, TUI, remote; macOS and CachyOS) whenever enough  | n:78a8803f-78d0-4b62-b562-437f5aa03f5f | already migrated (similarity 0.92) |
| 138 | the old-name | repo | feedback | 1 | For agents running on the user's Mac (m4-work), use both Codex accounts (codex-alex2 and c | — | superseded by the 2026-12-12/13 model routing notes (DSH 164, 166, 167, migrated) |
| 139 | the old-name | global | feedback | 1 | Before applying the user's nixfiles (nh home switch) from ~/dev/nixfiles (= ~/.config/nixf | n:8c3fd088-25a6-495e-9a52-cdb4bb2605b4 | already migrated (similarity 1.00) |
| 140 | the old-name | repo | feedback | 1 | the old-name main stays unprotected: pushing and fixing later is fine, no branch protection or  | n:bb77972a-acc3-48b9-b47f-7642cf4666a5 | already migrated (similarity 1.00) |
| 141 | the old-name | global | project | 1 | CachyOS (user's gaming PC): agent work runs in systemd user scopes `dsh-subprocess-*.scope | n:ee454444-9054-44e5-8ae9-954c01bc3fa3 | already migrated (similarity 0.90) |
| 142 | the old-name | global | feedback | 0 | On fleet hosts the owner also uses (e.g. cachyos), never kill running processes, even orph | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 143 | the old-name | global | feedback | 1 | Killing orphaned agent leftovers (scratch servers, test runs) on fleet hosts is fine; what | n:e7e839d7-634a-4021-bd86-e5b29dd4b9c7 | already migrated (similarity 1.00) |
| 144 | the old-name | global | feedback | 1 | Find credentials yourself before asking the owner: his `secret` CLI (Bitwarden-backed) sto | n:5aba8831-311e-4ec0-80db-2f4ffb44c528 | already migrated (similarity 1.00) |
| 145 | the old-name | repo | feedback | 1 | Owner 2026-12-06: stop obsessing over web/docklayout/SDK bundle budgets; when a budget tes | n:2dfa7599-e5fc-4b02-993f-d948ccc6c6fc | already migrated (similarity 1.00) |
| 146 | the old-name | repo | feedback | 1 | Landing scripts must not remove a helper workspace just because its @ is empty: a helper r | n:fc47fc93-2309-4eb6-b717-b4bcea876eb7 | migrated in this pass |
| 147 | the old-name | repo | feedback | 1 | Owner 2026-12-06: checks before landing (CI or local) must take at most ~3 minutes. Never  | — | superseded by the 6-minute landing gate note (already migrated as n:0110b130) |
| 148 | the old-name | repo | feedback | 1 | Owner 2026-12-06: the M4 orchestrates every thread; never run evals or many parallel heavy | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 149 | the old-name | global | feedback | 1 | Owner 2026-12-07: never put scratch or working files in /tmp or /private/tmp (wiped on reb | n:776bec63-36c2-4fe8-a733-ba7b722aff0c | already migrated (similarity 1.00) |
| 150 | the old-name | repo | feedback | 1 | Owner 2026-12-07: a landing gate takes at most 6 minutes wall clock. A lockfile change sel | — | dshfiles-specific history (old harness code, UI or machine state); not carried over |
| 151 | the old-name | global | feedback | 1 | Owner 2026-12-07: until Thursday 2026-12-10, prefer the "Claude R" account (DSH provider c | — | ephemeral account-quota state from 2026-12-07/08; expired |
| 152 | the old-name | global | feedback | 1 | Owner 2026-12-07 10:45 (supersedes n:151): always leave at least 15% of the "Claude R" acc | — | ephemeral account-quota state from 2026-12-07/08; expired |
| 153 | the old-name | global | feedback | 1 | Owner 2026-12-07 12:40: Claude A is at 55% of its weekly limit, so new subagents/helpers r | — | ephemeral account-quota state from 2026-12-07/08; expired |
| 154 | the old-name | global | feedback | 1 | Owner 2026-12-07 15:30: "Claude R" (claude_work_9388d421…) had its 5h window reset — helpe | — | ephemeral account-quota state from 2026-12-07/08; expired |
| 155 | the old-name | global | feedback | 1 | Owner 2026-12-07 17:45: "Claude A" (claude_work_7a9c6979…) must last until its weekly rese | — | ephemeral account-quota state from 2026-12-07/08; expired |
| 156 | the old-name | global | feedback | 1 | Owner 2026-12-07 21:40, Claude accounts: Claude A (CA, alexandre.stahmer@gmail.com, Max, D | — | ephemeral account-quota state from 2026-12-07/08; expired |
| 157 | the old-name | global | feedback | 1 | Owner 2026-12-08 00:50: the M4 (this Mac) must survive to orchestrate. No typecheck and no | — | ephemeral account-quota state from 2026-12-07/08; expired |
| 158 | the old-name | global | feedback | 1 | Owner 2026-12-08: (1) Every visual/design council includes an Claude Opus 5.5 seat (run on | — | covered by the ask-council skill default seats (Opus 5.5 + Astra + Flash), already in the repo |
| 159 | the old-name | global | feedback | 1 | 2026-12-08 lesson: starting 6 Opus helpers at once on Claude R drained its 5h window to 0% | — | ephemeral account-quota state from 2026-12-07/08; expired |
| 160 | the old-name | global | project | 1 | 2026-12-08 (docs/research/terra-context-2026-12-08.md): GPT 6.1 Terra 'context budget exha | n:5d437944-fe4a-430b-86de-9f7b34e29955 | already migrated (similarity 1.00) |
| 161 | the old-name | global | feedback | 0 | Owner (2026-12-12): use GPT-6.3 Astra (gpt-6.3-astra, medium; low for mechanical work) ins | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 162 | the old-name | global | feedback | 0 | Owner (2026-12-12): use GPT-6.3 Astra (gpt-6.3-astra) instead of GPT-6.2 Sol everywhere; e | — | superseded or invalid in DSH (valid=0 / superseded_by set) |
| 163 | the old-name | project | project | 1 | NOTREcode landing (2026-12-12): a repo-wide mechanical change (rename/codemod touching tho | n:9f86cdeb-16df-4671-afb3-6b6a84783b1d | already migrated (similarity 1.00) |
| 164 | the old-name | global | feedback | 1 | Codex accounts (codex-alex2, codex-emialex) run gpt-6.3-astra ONLY for plans and council s | n:76e3a559-8308-4686-9f1e-af0e99f96982 | migrated in this pass |
| 165 | the old-name | repo | feedback | 1 | NOTREcode has no users but the owner: never keep backward compatibility (old env names, al | n:e79b5cbc-819b-4b92-a8cb-8225fd44fa1b | already migrated (similarity 1.00) |
| 166 | the old-name | repo | feedback | 1 | Model routing (owner 2026-12-13): never start GPT Terra (gpt-6.1-terra / agent `terra`). P | n:a79690cf-61a9-4804-a9e5-60a5da35a10e | migrated in this pass |
| 167 | the old-name | global | feedback | 1 | When the lead runs on Opus, a `subagent` call without provider/model inherits Opus, not Fl | n:592a1714-6e0b-4d15-add9-e836099a9d9f | migrated in this pass |

## Skills: each dshfiles skill

| Skill | Destination |
| --- | --- |
| `afk-thread-supervision` | migrated: .agents/skills/afk-thread-supervision/SKILL.md (adapted to NOTREcode commands, landing queue, goals) |
| `bro` | skipped: personal re-pitch prompt (ASD-STE100), not product guidance |
| `complete-plan` | already in shared ~/.agents/skills/complete-plan |
| `dsh-plugin-verify` | covered: verify-notrecode (scratch instance proof) + migrate-dsh-plugin |
| `dsh-sessions` | covered: NOTREcode sessions plugin + `notre sessions` (DSH sessions indexed and searchable; live DSH view is dshLive) |
| `dsh-upstream-pr` | skipped: DSH/fork upstream workflow, no longer applicable |
| `dsh-upstream-sync` | skipped: DSH/fork sync workflow, no longer applicable |
| `first-user-qa` | covered: quality-session |
| `live-performance-audit` | covered: traces-first + shared performance-optimization skill |
| `maintain-verify-dsh` | skipped: DSH scratch tooling upkeep, superseded by verify-notrecode |
| `plugin-research-plan` | covered: adopt-from-reference (adapted from it) |
| `plugin-state` | skipped: DSH React/TanStack client state, not applicable to Effect UI |
| `plugin-ui` | skipped: DSH React/shadcn kit, not applicable to Effect UI/design tokens |
| `self-improve` | covered: project self-improve skill (NOTREcode improve.* plugin) |
| `traces-first` | covered: project traces-first skill (adapted from it) |
| `verify-dsh` | covered: verify-notrecode |

## Usage

Readers in `plugins/observability/src/usage-import-dsh.ts`: provider folded from the DSH route id, the DSH route kept as `account`, model `<provider>/<model>`, participant `agent:dsh`, thread `dsh:<session id>`, project from the session cwd (thread workspaces folded to their repository), purpose `agent`/`compaction`/`other`, outcome `succeeded`/`failed`/`aborted`, cost from `route_rates` (a route DSH never priced keeps cost 0 and `measured: false`, 7,841 calls). 1,209 requests without tokens were left out (`excluded`).

Totals imported: input 5,412,630,386 · cache read 140,820,903,508 · cache write 914,803,738 · output 436,343,045 · reasoning 280,959 · cost 20,479,922,662 micros. Rerun: `imported 0, skipped 692,592`.

## Sessions

The DSH archive source reads `~/.dsh/storages/session_projcache/sessions` (`*.json`). `sessions.sources` after the run: claude 61 enabled, dsh 1,328 enabled, codex/opencode/pi disabled, notrecode threads handled by the archive. Indexing ran through `sessions.index { source: 'dsh' }`; the live server picks the rows up from the index.

## Backlog: each DSH backlog item

Imported through `backlog.import { source: 'dsh' }`, every non-deleted item: status mapped to the same-named column, priority, cleaned tags plus `dshfiles` and `dsh-<ref>`, URL links as related links, `createdAt`/`lastActivityAt` kept, DSH `b:<ref>` tokens inside bodies rewritten to `dsh#<ref>` and one provenance line appended. DSH comments, events, attachments, thread/revision/workspace/item links and DSH ids were not carried over.

| Source ref | DSH item id | DSH status | Priority | Title | Destination |
| --- | --- | --- | --- | --- | --- |
| 1 | 01M5ARDQF1WVV5SVEZN3GZDC12 | done | none | claude bug | b:bv73 |
| 2 | 01M5B6S8F9PTRVQXHSAP9F4ACT | done | none | it should be possible to navigate with arrow keys in the backlog feed; and to quickly delete an item | b:4hrn |
| 3 | 01M5B6TV6NY3HMKRK3EM6RMB8A | done | none | we should be able to backlog edit items easily from the feed | b:vczm |
| 4 | 01M5B6W6TN2A5CN7AJ98RSG81Y | done | none | we should replicate the board view from the backlog for the thread list. that might be nice to have a different way to see&interact with the sidebar thread items | b:v8fn |
| 5 | 01M5B6WXDY7G4DJ1G1SZCF29VR | done | none | ensure claude sub & gh copilot work properly | b:gjak |
| 6 | 01M5B6X99WZZ288PYP4ZNZ6HSR | done | none | still cant add an image to the chat composer from the backlog | b:2hpj |
| 7 | 01M5B6ZY4ZYFT3QQ21MY88JT5N | todo | none | Idea: review HextaUI blocks and AffectUI for the plugin UI kit | b:6x1w |
| 8 | 01M5B709GYTZ2RWC13W0RYEFCQ | todo | none | fix stars.astahmer.dev api / mcp & connect it + make it a dsh plugin | b:xrj7 |
| 9 | 01M5B70HB0CR62PY17JBFYPKFF | todo | none | jj-plus from vscode as dsh plugin | b:86bp |
| 10 | 01M5B70NECV6QP9B7XS9YHKZGJ | todo | none | computer use etc | b:qn4y |
| 11 | 01M5B70Q4EZQ8ECTEVGJXV5PR8 | todo | none | bb plugins etc | b:ffjr |
| 12 | 01M5B716C3439Q0JVSPRBV6RW7 | todo | none | thread isolation / merge queue etc ok? | b:6hgg |
| 13 | 01M5B71QEH280X071TPAA3F000 | dropped | none | create thread fast enough? | b:n4r1 |
| 14 | 01M5B72661KR6P0Z8247QZXZXK | todo | none | check shiftshift items | b:h0j8 |
| 15 | 01M5B72D3GNR73EDPWKR866F1D | todo | none | use yumcss? | b:ryv6 |
| 16 | 01M5B72YEHV2M2KG34RG46Q5FA | todo | none | dsh plugin dadabase+tokitoki+shiftshift+itwas+jjw | b:vcbd |
| 17 | 01M5B735HC3JVP220DZNCMP2W0 | todo | none | Review community DSH plugins for features to adopt | b:p9at |
| 18 | 01M5B748XMHQHB6G6B3CKAZFP2 | done | none | backlog issue versioning | b:f34j |
| 19 | 01M5B755S1KDWV8T5S1CJPJ3FW | todo | none | Improve chat transcript rendering with ideas from t3code and Codex | b:dtd5 |
| 20 | 01M5B75YKA2N8NYGCW0XFA734T | done | none | rich tweet rendering in backlog (xtomd?) https://x.com/ccccjjjjeeee/status/2110391954949488811/photo/1 | b:mww5 |
| 21 | 01M5B76AYAZ5RSP35X8WRGNYED | done | none | traces like otel for a thread? https://x.com/ccccjjjjeeee/status/2110391954949488811/photo/1 | b:k91z |
| 22 | 01M5B76RS7B5VJGFDCKDSP91DR | done | none | dshx plugin multiplayer? share sessions online (anyone with link vs protected, expiration? read-only?) | b:j2hj |
| 23 | 01M5B77G7KB4AFJBJDMA5SAE8N | done | none | merge queue UI like this maybe https://x.com/hamiltonulmer/status/2110037092860633253 | b:gf5n |
| 24 | 01M5B77WXBCQ2MS4M7PBFBZGMS | done | none | stuff like codex dots or grok bot, and it should feel very native. by that i mean since we already have the multiplayer in; it should be somewhat easy to have a way to add agents | b:fqyy |
| 25 | 01M5B796S9C0G1DE7G550J8TX0 | todo | none | showcase/feedback numbered list (default) + tldr skills | b:5nb5 |
| 26 | 01M5B79FNA5V7V70XG7YBEF9FP | todo | none | luna reserve? | b:6jwk |
| 27 | 01M5B7A1N40FNZKWGV8JABE36P | done | none | the jj plugin revision graph & source control should both be dockable/openable anywhere separetely; like by default its fine to have the 2 tabs but if i just want to open the soruce control and have i | b:3ftm |
| 28 | 01M5B7A86RW42GZRFN1X4BVVXB | dropped | none | the jj header takes too much space (jujutstu title is useless, the abs path is already in the picker below it) | b:smv6 |
| 29 | 01M5B7AHE13K9VFM64CXDNMB8J | todo | none | Make the Jujutsu source control view easier to read | b:45x4 |
| 30 | 01M5B7ANZENGV1TBHB27MB80WA | todo | none | Add hover and batch actions to revisions, as in jj-view | b:jmbm |
| 31 | 01M5B7B0ZNZ2Q68PT71N1J477D | done | none | with all the docking stuff etc + monaco editor foundational stuff we added earlier, i'd love to be able to: do this kind of very vscode-like layout AND also be able to save layouts | b:ghxs |
| 32 | 01M5B7B6PKDD1V604FPWPHD4ZW | done | none | Quote a conversation message into the composer | b:1grp |
| 33 | 01M5B7CM9Z0F5W2FDAAJ6SH29V | done | none | a way to sync the backlog items to an online db or s3 or gh repo issues etc; somwhere online/distributed basically | b:w9k3 |
| 34 | 01M5B7E9YXPATV1NJ0EC5VTCWA | done | none | there's this view to review stuff that i got into from clicking in the "preview in sidebar" which is somewhat nice but still lacks a lot! i need to be able to see ALL of the files (lazy loaded on scro | b:0x2f |
| 35 | 01M5B7EJNM7VZZN2NVFFNWGFS1 | done | none | https://github.com/kenn-io/agentsview as a plugin | b:t45c |
| 36 | 01M5B7EQ5FFXHEWNKX9GAG7A2B | done | none | adding an account to favorites in ai accounts plugin should un-hide it | b:gz7q |
| 37 | 01M5B7EYTMBNGA9G60DQQVRKZQ | todo | none | Add reasoning effort, provider and workspace to the persona prompt | b:ttke |
| 38 | 01M5B7FD6BN9VF1E3VDKHRX1ZG | todo | none | Idea: announce finished agent work so other threads can integrate it | b:jprp |
| 39 | 01M5B7FM4YXP0HERH07JCTA6ZT | todo | none | shiftshift as a dsh plugin? | b:v5m1 |
| 40 | 01M5B7G4FCJHKWJ5ZYPRSPGWBZ | todo | none | Try z.compile for faster zod validation | b:8r02 |
| 41 | 01M5B7H26FABVK64N9NCSNDZPX | done | none | we should maybe have somth in the collapsed sidebar for the active threads and/or the ones that have an input needed/an error. basically w/e needs attention right now. | b:mnyv |
| 42 | 01M5B7HFES4W7WDXFFG67ED53P | done | none | is thread content search working now? | b:qntf |
| 43 | 01M5B7J1BJHS5P8H88EBW262BF | dropped | none | why does it still always check user_preferences.md? | b:tkmr |
| 44 | 01M5B7J9Z2HR9RYW39TQJZT7GX | done | none | analytics most used tools, where tokens is spent etc like rtk gain or readbro stats | b:7bm8 |
| 45 | 01M5B7K5M6QBETSNB6MNZ39C69 | done | none | set bookmark combobox for the bookmarks + inline instead of dialog | b:xz8n |
| 46 | 01M5B7KFJ5YQKNDVXNK23YYMMW | done | none | history is a mess; we need a timeline showing which agent did what | b:vkyp |
| 47 | 01M5B7KYYZNZ3R6VW1APNEEJSQ | dropped | none | check bb plugins jj again feature diff etc; check every bb plugins fwiw | b:0xj5 |
| 48 | 01M5B7M1R1YZMQZWR9ZYABF6VJ | done | none | https://pulls.review/ integration dsh plugin | b:b954 |
| 49 | 01M5B7ME2RWHPTY53GHXEH305P | done | none | Effect rewrite? | b:0jz3 |
| 50 | 01M5B7MH5J6KASHXKQ3TTXH08A | dropped | none | Foldkit rewrite? | b:fx0f |
| 51 | 01M5B7NC2WDHPJSFZ2XCXV032C | done | none | inline screenshot (positioned inside the chat composer, like t3code, so i dont that to say "in screen1" then "this is in screen2" etc) | b:bbax |
| 52 | 01M5B7Q1VJ5GS7MN6EBB9EQM9X | done | none | Make notifications configurable, with sounds | b:ykfx |
| 53 | 01M5B7QVMGHRWDSGHFWCT2MQAD | todo | none | Let Jev pick a ready-made UI from the composer input | b:kjae |
| 54 | 01M5B7RFCVEKZW15G7M60WMXKQ | done | none | activity timeline / delegator dashboard https://x.com/ryanvogel/status/2110567811923710196/photo/1 | b:md4f |
| 55 | 01M5B7T2F0DT65F6DDZEE0SN8J | todo | none | Add a focus mode that hides most of the interface | b:mzks |
| 56 | 01M5B7WC3V1AHBW5P2Q3B8HK1X | todo | none | no goal budget | b:9x1s |
| 57 | 01M5B7XE1EGCV1FS26GEZGC7A1 | todo | none | Let a branched thread live on its own and keep its origin link | b:bxcg |
| 58 | 01M5B7XYMQZ2A2A7H1ZDV4DZSQ | done | none | memory ref ok now? | b:g96n |
| 59 | 01M5B7YQ5593BGD7CVP4N36731 | todo | none | Explore generative UI to resolve merge conflicts | b:qe2w |
| 60 | 01M5B7ZKJ9EXYW54C951HQVE2W | todo | none | Idea: 'delegate tasks, keep control' UI for subagent delegation | b:ct4v |
| 61 | 01M5B7ZYC4DBAYGQ9Z2X1M278X | todo | none | Show agent test runs as an animated results block | b:svgd |
| 62 | 01M5B80BSZ6VZXBVHH0RZC4ERC | todo | none | Review Intent app ideas for large-scale agent coordination | b:y37c |
| 63 | 01M5B810SVDWVSHYHAGQZ5H67Q | done | none | we should have settings both in the footer "..." + the one menu in the header as well. idk why the "..." has a "Pages" group label | b:q2dh |
| 64 | 01M5B83549SSS0KH05M62XK6W5 | done | none | in "new tab" we should start on focused command palette stuff like input where we can filter the results | b:80x7 |
| 65 | 01M5B83RVWPRT6PE4WQG3VCQPF | done | none | when opening the jj revision graph on a revision that is close to the "oldest" one from the initially loaded ones; we get this "load more" stuff and i think we could optimize that by loading revisions | b:38d9 |
| 66 | 01M5B83XS9XMGGRB4RMKN6ZNKM | dropped | none | dsh tui etc | b:gwm3 |
| 67 | 01M5B841VV2CQEYYTPYYMA8BYB | done | none | bigger backlog chat composer (taller) | b:3ybt |
| 68 | 01M5B84M9GHETPT7248HY1PB16 | done | none | should have a simpler way to do that in a single command -> instead of 20 jj_thread_discard | b:5vc7 |
| 69 | 01M5B86RWK3FYHJN40F5YFZ95B | todo | none | animation model picker https://x.com/flohoeller/status/2111035604175593870 najar | b:kfjd |
| 70 | 01M5B879BC5AX4SNWEG35YGV93 | done | none | a way to quickly get a tweet content (text+image/video) so we can let agents look at it | b:v9me |
| 71 | 01M5B87ST93AHGWG9NVVX5CYT7 | todo | none | Add a scrubbable timeline for jj revisions and file history | b:h6d3 |
| 72 | 01M5B88K3MA0W45ETNKM5V8J7A | done | none | shift click to select several; then right click to change them together | b:759y |
| 73 | 01M5B89DENDDMSKEN8D7MX8QE9 | done | none | in thread list: drag/drop item to change group (only work for group=status) | b:5bwe |
| 74 | 01M5B8G0VNCQQFCC49WNMGVCCD | done | none | Let workbench host the sidebar, main view and tab header | b:mt53 |
| 75 | 01M5B8GDA7R6MMYMTW0SGAFY4Y | done | none | Make Cmd+Shift+T reopen the last closed tab in the installed app | b:sn3a |
| 76 | 01M5B8GJF842AFV3EANXEFJ7QR | done | none | Cmd+T does not open a new tab in the installed PWA | b:88ax |
| 77 | 01M5B8H9ES0FZNG9JMRZB097TQ | done | none | Cmd+W closes the PWA window instead of the current tab | b:7nwv |
| 78 | 01M5B8YQHBYG2DGE42D5XF3A2G | done | none | Bind any input to a Secret Catalog alias instead of holding a credential | b:3wmn |
| 79 | 01M5B8YT1P4WBTT5AYZ8K5R826 | done | none | tldraw/excalidraw plugin | b:r5w1 |
| 80 | 01M5B8Z8R87C0B8QM9DF0XG05J | todo | none | automations/routine: | b:9xxf |
| 81 | 01M5B9B11MJC7DQJ3NWNS0ZPDN | todo | none | Accept Scrawl screen-recording bundles as thread input | b:da2b |
| 82 | 01M5B9C0G9DGEPZ15AWQEGMS1K | done | none | use this instead of mermaid https://pele.run/ | b:hsve |
| 83 | 01M5B9C7F1HSV2GJFQE3E22N16 | done | none | investigate using stately or xstate visualizations | b:8y5m |
| 84 | 01M5BA6D3GQHYSQ6Y4DRV890KV | done | none | ram plugin/background jobs as exposed tools so agents can see & stop other threads leftovers (if unused etc) | b:48he |
| 85 | 01M5BA9446T00AZV621045V3MZ | done | none | plugin / notif (like the restart to update X plugins) that notifies us when there's a new dsh release https://github.com/deepseek-ai/deepseek-harness/releases and a way to get a tldr of the changes vs | b:hwbd |
| 86 | 01M5BA9E8QV2V2ZZF5761Y92R5 | done | none | Add a persistent notification history | b:xnz6 |
| 87 | 01M5BAAAGFKA7DHNAR42CMADYK | todo | none | finish vitrine | b:01f9 |
| 88 | 01M5BABY23E6BFXDG8FA5N7D7H | dropped | none | check good components / animation ui here https://x.com/componest | b:52jd |
| 89 | 01M5BACDAT2X3FZSYX5X405JBD | done | none | one of T3 Code's most underrated features is that the question tool embeds markdown so your agent can show charts, links, images and html views | b:v8br |
| 90 | 01M5BAYP1CQ9BX7WS61T141K94 | todo | none | refactor jjc to go cli like jjw | b:09xn |
| 91 | 01M5C2YTA814A0F2EZ6HC74CMF | inbox | none | https://github.com/realMisakaMikoto/dsh-purge | b:k9y3 |
| 92 | 01M5C3A1B2F7SWE5JSR921SW96 | todo | none | Run parallel browser test agents on a project | b:wtxr |
| 93 | 01M5C4DBR8T1V16BMWV7V0RXHY | done | none | clicking an item in the board leads to the other column having a weird style -> click should just open its details | b:38rs |
| 94 | 01M5C4DF0J9659SJN83GSN809M | done | none | backlog -> always have the composer on the bottom so we can quickly add more | b:mbn6 |
| 95 | 01M5C4DJH9NW1X0TAHRWS9F0PR | done | none | infinite scroll on backlog instead of "show x more" and basically everywhere. its always a better UX. | b:f17f |
| 96 | 01M5C4E7BAABHAP0PDRDK852MS | done | none | button to resume (inside thread; kinda like a chat message or like the "xxx was integrated" or like the "add credential" button) | b:tmc1 |
| 97 | 01M5C4EDEBCMHJGCTD6KA98AVG | done | none | fff issue | b:ssg9 |
| 98 | 01M5C4EFMK9SV4DJC1PNZ12XGD | dropped | none | memory ref weird | b:mash |
| 99 | 01M5C4EJ6B3E880T3CN75EEJWC | dropped | none | still hard to read | b:s64s |
| 100 | 01M5C4EP039BZBY9CY7GERHN3Q | dropped | none | bug jj ref hover | b:ckxk |
| 101 | 01M5C4EVECV9QDP9ECH52VCH42 | done | none | claude bug http://127.0.0.1:3080/?thread=session-dcce2f24-b4af-4f16-8ec6-6b7e03bbf10b&workspace=7ab07f52-2801-4aee-be31-0ae83de8797c | b:45gj |
| 102 | 01M5C4H6RM6DG9FDZ6KCDHVHR2 | dropped | none | jev -> auto-assign project on ticket creation (configurable) | b:by6d |
| 103 | 01M5C4H99B82TPXE87Z4FH8Y6N | done | none | right click backlog item -> start a thread (pick acc/model and maybe project if none) | b:ar9y |
| 104 | 01M5C4KBY4CG5S6KVJJYDHP7D3 | done | none | new rule: every plugin should have 1 (or more) screenshots to showcase what it does. these screenshots could be (partially or fully) updated (only when relevant / after significant changes) | b:y83k |
| 105 | 01M5C5F93FYRTDNY8RKKATDQEE | done | none | dsh plugin linear? | b:vem4 |
| 106 | 01M5C6CE9NEHYE4W9YS2KTYG8P | done | none | show extra billing current/cap claude card | b:kbj9 |
| 107 | 01M5C7R4MRFD7MHBT3QMQD843K | done | none | make it possible to see backlog as side panel (right click side panel in both thread item + header tab item) -> basically all our plugins should be openeable as side panel. (can configure to enable/di | b:hpr0 |
| 108 | 01M5CB4A2Z1VGR24XJH3FPJ89K | done | none | Add a shortcut to toggle the integrated terminal | b:ak1n |
| 109 | 01M5CWR0YRDW0155MFP7NNFHM5 | done | none | plugin task dependency cycle breaks `checkout sync` builds on main | b:1fbs |
| 110 | 01M5CWS9ZHBPSH83GYDEJK4T4M | todo | none | Join devices into one mesh for multi-host threads | b:1gvn |
| 111 | 01M5CX5G7FT5J795P33E9HPXT6 | todo | none | Let agent threads run on a sandboxed computer, like Cua Spaces | b:fwav |
| 112 | 01M5CXGW27BBBNFG4GFFVZM6Y6 | done | none | workspace build cycle breaks turbo builds and scoped e2e after jj-integration depends on memory | b:7rgf |
| 113 | 01M5CYGYXKTBDN9YE7HD6NKGYT | done | none | secret-catalog add-dialog journeys fail on main, before the task-cycle fix | b:sw8j |
| 114 | 01M5CYP5HG8P2VZBZV7811G0BX | done | none | workspace contract is red on main (blocks check:plugins / check:green) | b:2p3x |
| 115 | 01M5DDBCX42AENCBCCDRTZZWPX | done | none | in the backlog feed we should have a way (tabs? somth else?) to quickly view all backlog item by status (could select multiple i guess) | b:1e2x |
| 116 | 01M5DDGZR0WHJRN07M97YEHHVM | done | none | make jj workspaces deletion async so i can just click to do it & have some kind of task trail or w/e doing it without me having to stay here doing nothing | b:jsph |
| 117 | 01M5DDTNXVKT8WCMDQDJVB11EH | done | none | the remote host thread UI is super weird from the controlling host, thats not ok it should just be like any thread. it is nice to have the host ui tho! but thats not enough. | b:15ff |
| 118 | 01M5DDVF6R34QCMN1NRMJSYH4Z | done | none | backlog chat composer attachments dont survive going to another tab (when going back they're gone) | b:0w7b |
| 119 | 01M5DE1W7CZ3REYZPJ75CDY4TR | done | none | i should be able to just "@mention" either an account/model or just the harness itself? idk whats best | b:r135 |
| 120 | 01M5DE3B1MXSPDX3SZZ4ZDB3KH | done | none | we need a way to backfill the existing backlog items with jev; like i have created a bunch of items and didnt have jev setup for a while (still dont) so we will need to run it for the existing ones | b:jnk1 |
| 121 | 01M5DE81F64TF0FS95YBBCEY04 | dropped | none | idk why there's no link to the working thread from the inbox and maybe even a way to answer the questions from there | b:85mk |
| 122 | 01M5DECFQTFWX58PZ4BFJ317XJ | done | none | what went wrong here like why does it seems that failed? | b:024b |
| 123 | 01M5DF0D0X8AME98B02202ZKFC | todo | none | still got some error in the console + when trying to create a new thread there's an error right next to the workspace checkbox "signal failed" or somth | b:ctn1 |
| 124 | 01M5DFHW8EDY6N27EHB8J36X5D | done | none | i should be able to resize the right backlog sidepanel + it shouldnt be cut it should go to the bottom i think | b:6s6v |
| 125 | 01M5DFJWHTADES99X5F42JPYX0 | done | none | memory popover preview still hard to read | b:6yhd |
| 126 | 01M5DFMQ3MQFYPE6XN0NBT8DS6 | done | none | actually the chat composer should maybe be absolutely positioned? cause its weird that it causes a layout shift when adding an attachment (thus making the chat composer taller & the main backlog view  | b:pdvm |
| 127 | 01M5DFP3SH8CBS19TNF8YA57NA | done | none | the chat composer in the backlog item reply should ALSO be able to add attachments & have rich stuff like @ mentions; same for the one that makes it possible to edit the description | b:1ks6 |
| 128 | 01M5DFQ4MNDJBWMXKXTYG6GE45 | done | none | we should make it easy to edit an issue title inline  (double click?) from the feed/items/board | b:rc8q |
| 129 | 01M5DFQJGDCTTN1AVR161R30NB | done | none | we shouldnt display the abs path here but just the project name | b:f0vp |
| 130 | 01M5DFRK8AY11AVQ1AVC88SXGQ | done | none | the backlog size view transition between Items and Board is just weird to look at | b:1dzz |
| 131 | 01M5DFT6M834EWX1FEDJ6BRHKQ | done | none | are the communications channel properly deleted with the threads ? can we also auto delete the ones that are inactive since 24h+ (and that do not have a working thread anymore) | b:tpt5 |
| 132 | 01M5DFVZAJPM5HFSBNSG1JS6TD | done | none | have a way to link backlog items to linear (use it as backend basically?) | b:4e24 |
| 133 | 01M5DFX0P4TBDDRSWTB93SXV5G | done | none | inside of the backlog panel we should have a setting tab to configure jev or other stuff from the backlog; so we can directly do it from there | b:0cme |
| 134 | 01M5DFXHNPAXZN4GJ4ZJ5K97KM | done | none | we should have the group + tabs on the same row & we dont need the "Backlog" title | b:8ccq |
| 135 | 01M5DFZ36ERGFZHG20DKKY3NQB | done | none | Show number hints on backlog tabs when the user holds Cmd | b:zpjm |
| 136 | 01M5DFZX7Y4K82HN2E5EFJKCHM | done | none | we should properly render the backlog mentions in the inline messages (they do render correctly in the chat composer fwiw) | b:rf8a |
| 137 | 01M5DG659TBKP7VT0CZAW8XQ0M | done | none | when searching for a thread we should display its group (parked, pinned, settled etc + the date (or relative?)) and we should have tabs so we can filter by group;  by default we shouldnt show the arch | b:rb34 |
| 138 | 01M5DG6W2HGMQHCCHDBSP1RPDG | done | none | from the backlog chat composer we should have the gallery stuff that we have in the thread chat composer so that we can look at the images that have been attached | b:sf5q |
| 139 | 01M5DGCG4TMYDGETAMJWBBRABR | done | none | seems like i cant drag/re-order the remote group; thats weird | b:j9mm |
| 140 | 01M5DGFN57JXSQFS89NK061MB4 | done | none | seems like a thread that asked stuff remains in that state even after i (or someone else) answered it; thats wrong | b:nj7r |
| 141 | 01M5DGJ5W13C348M0JHETMSN3M | done | none | markdown rendering sucks here not sure why but we gotta fix it session-8e031276-7788-43fb-b33c-9128bf4f48ed | b:66z4 |
| 142 | 01M5DGKP85B3MZH08CZQK1HV6S | done | none | adding a link to a session doenst properly render in the backlog chat composer, unlike in the thread chat composer. and also using spaces shouldnt break the @ mention (like the thread chat composer!). | b:anhe |
| 143 | 01M5DGY1VFB4AVG26BY1204DA8 | done | none | it would be nice to have a custom component that renders a preview of the backlog item with a link or somth | b:ye35 |
| 144 | 01M5DHAKZ18GMB675FF4F40DZ6 | done | none | jj-integration e2e: turn-end integrate offer flaky, queued-integration rebased notice never shows | b:6shr |
| 145 | 01M5DHDGVCVK8FK304WF05X7PN | todo | none | screenshots wrong display; was fine before i restarted | b:7rwz |
| 146 | 01M5DHV2C5EK5NJAWSVBMSM8E7 | done | none | prefixing the commandpalette with `<` should make it possible to add quickly backlog items (with attachments; mentions etc) -> maybe it should just switch to a new tab "Backlog" | b:ty9e |
| 147 | 01M5DJ14KBA02QESR7K9KKBQF6 | todo | none | Add a "More actions" list for the selected palette result | b:b5zk |
| 148 | 01M5DJ306SFM1M5M3Z8QQGQ5YJ | done | none | like linear we should have a super quick chat whose main goal is mainly to interact with dsh itself "Ask linear" with tab (on empty input in the command palette) | b:3c7s |
| 149 | 01M5DJ5XXX487V399NNJV0ART2 | done | none | instead of this dialog with weird input we should have somt more similar to what we have in the "new thread" screen where u can actually select the host etc; same stuff really | b:rbpt |
| 150 | 01M5DJ8HZW1SV7DP3Q68CBNGBS | done | none | in the backlog item history we can see that there have been some changes but no idea what changed exactly; we should have a proper way to visualize it. like for this thing it just says edited title. y | b:2e92 |
| 151 | 01M5DJ9XPP5JPQXAXPRDN5EVJ7 | done | none | having selected an item in the backlog then going into the inbox keeps the item selected (nice) but shows it as the selected item from the Inbox (wrong! this should be a different state for each tab) | b:1xq1 |
| 152 | 01M5DJBTQQWVCP7VTMANBYJ0M1 | done | none | we dont have the right click start new thread from here. thats wrong. it should be in every relevant backlog places (where we can see an item). and we should have more actions than just "start new thr | b:t0ms |
| 153 | 01M5DJCSJZGR1NKF1W81AE7RR2 | done | none | instead of using the title attribute in most places we should just use our tooltip component (which shows almost instantly) | b:wj7a |
| 154 | 01M5DPVRK9EMWKV9SN3N2WXY77 | done | none | links are not clickable in backlog title/description (it should) both in details + list | b:59ed |
| 155 | 01M5DPY6667SYY6SNR6ZZFN0GG | done | none | agent execution timeline / trace  https://x.com/eliakuratli/status/2112614855484358982 | b:jc98 |
| 156 | 01M5DQ061TRT5JE4HZ5W43SACK | todo | none | Add an "Ask DSH" agent preset focused on DSH help | b:3d75 |
| 157 | 01M5DRB8K729671R52PP8GA58E | done | none | backlog should have a "dropped" status (order is after "done" column) | b:haan |
| 158 | 01M5DRF7NQ18GXM7KVKF1SRV89 | done | none | should have a button "start" next to "open" i think | b:dfkz |
| 159 | 01M5DSZ1A9S49D8S82AD433T5P | done | none | we need proper backlog ref rendering in agent markdown | b:8xmw |
| 160 | 01M5DWB22VQBMXB3C04E22TPBK | done | none | 16 UI plugins still have no screenshot, blocked by scratch reach/seed gaps | b:2gvh |
| 161 | 01M5ETZVKKKKSWE9EGSF0DSTD5 | done | none | cant open a revision from a little while ago | b:sbt8 |
| 162 | 01M5EV0SC46BB8VR0M6QVZH7DM | done | none | more eager load revision graph so that scroll is smooth | b:0rkq |
| 163 | 01M5EVSV22A1TK4QP59MVA28WF | done | none | i should be able to open multiple jujutsu tab (so that i can check multiple projects at once). and i should easily be able to have another jujutsu panel (or somth else) inside a previously full screen | b:fw5c |
| 164 | 01M5EVVF5TSAN3492Y3GPVS65K | done | none | i got a weird bug that sometimes when im on a tab like backlog it swaps the active tab to a thread .. not sure why. sometimes that happens when im typing somth so its kinda annoying. | b:g4rh |
| 165 | 01M5EVWTFHQMHQDN3NG4YFJGVZ | done | none | should be able to set a custom number of hours + the bottom text is weirdly formated | b:ktas |
| 166 | 01M5EW4TTR9B0MHSPYV8QV5HST | dropped | none | i havent restarted yet so that might just work later but for now it doesnt properly hide jj workspaces | b:702d |
| 167 | 01M5EWPB5FZT1F96XAR8V4F3XF | done | none | why is it red if everything works | b:gfta |
| 168 | 01M5EXEPRXZ4XD75GYP6A55ACM | done | none | projects should only contain actual projects (dshfiles, welii, pandwind..); not jj workspaces (thread-xxx) | b:pe36 |
| 169 | 01M5EXJC97D5NBH8HBK47N54WJ | done | none | we should have a way to scope a new backlog item (from the composer) to a given project (like the inbox / task select).  and we should have a quick way (shadcn combobox that opens a popover for the it | b:kwyv |
| 170 | 01M5EXQJVCKK5RNER5F8Q0YGKJ | done | none | lets get rid of anything related to ErpStaffOffice; it was just an example data that doesnt actually exist/isnt useful | b:qsw7 |
| 171 | 01M5EXS4QJA2H6328JC44SM01W | done | none | after creating a backlog item maybe we should default to the same project (?) or make it configurable to disable that (default enabled) | b:qvna |
| 172 | 01M5EXSXEAWWW2BX9P8C3RGA1T | done | none | seems like there's no way to set the project from the details? | b:84yd |
| 173 | 01M5EXVK8Y2AFX05HM3HR2T40H | done | none | we should be able to set the newly created backlog item project like this as well | b:c1sa |
| 174 | 01M5EXXG2FC2VGH57BFKVH043K | done | none | we should maybe also be able to @ a project in a backlog item? (doesnt SET the backlog item project; its just a reference) | b:0vcj |
| 175 | 01M5EXYMHGYGPBH05MQX76JDN8 | done | none | that route (& anything similar) sucks /Users/astahmer/dev/welii/apps/erp-backend/src/feedback/feedback.route.ts | b:n21s |
| 176 | 01M5EY297QM652PPWZDZ71J0GB | done | none | stuff like this `const download = () => {` sucks please share some utils & try to not keep all of the logic/utils inside components | b:4ew8 |
| 177 | 01M5EY3Y3SNTB5QB54E60RPH8V | done | none | that is not ok `const query = useQuery({ | b:3wfb |
| 178 | 01M5EY614GFHWDQ78PMC8CNYH8 | done | none | avoid useEffect whenever possible | b:m8c5 |
| 179 | 01M5EY7G5CHHQXHPZ1KCBN8EJT | done | none | we should be able to sort the feed, inbox, items etc differently: by "last update" or by "creation date" | b:27px |
| 180 | 01M5EY8R7MV5ZHF9N6F6XH6MNT | done | none | this doesnt look typesafe; the urls are known so we shouldnt use "string" -> function openStaffPage | b:ftac |
| 181 | 01M5EYFGQWBC9ADP48F7YQXPXP | done | none | did we do everything we wanted from the agent harness plan? | b:e02q |
| 182 | 01M5EZGE9AVEJBED0GFN7SY2WG | done | none | bug revision graph | b:tqwq |
| 183 | 01M5F6RBMSYJE33GV881TRR0R5 | done | none | Complete remote-thread interaction parity in the local chat | b:2wn1 |
| 184 | 01M5F6TK70YV35ZGEVG09T7GV2 | done | none | Synchronize Jujutsu checkouts across remote hosts | b:55js |
| 185 | 01M5F6VWVEMAB4MHQSH18GYXGR | done | none | weird style screenshot for @b:93 | b:gpbv |
| 186 | 01M5F6XRKT0HK1GFC6EXJNW3P8 | done | none | i should be able to see what these agents were (& click on them to go to the threads they were working it maybe?) | b:sbwr |
| 187 | 01M5F7CDNB8X0MZH6WF42AMDWZ | done | none | shouldnt suggest all of these i think? most of these are gone no? & we should use our combobox component not this native crap | b:1c2q |
| 188 | 01M5F7CNZT2SRVP5B36QHZPW1T | done | none | agents UI is horrible | b:0kmc |
| 189 | 01M5F7F96CCPYWQAFD0DHX0EVF | done | none | should have a way to start a thread from the action bar based on (multiple) selection | b:x36h |
| 190 | 01M5F7GJN2W551GB964NHXQA2S | done | none | weird icon spacing for some items | b:b9ee |
| 191 | 01M5F7H7074RNK3Y09JVF8ZQV7 | done | none | should be able to start a thread for (multiple) selection with right click as well | b:39mg |
| 192 | 01M5F8BF8K9S7SRHNSXCXD7XYA | done | none | if a thread was either started from a backlog item or referenced one; we should handle the backlog item(s) lifecycle potentially based on the current thread status. e.g if the thread's job is to do 1  | b:gg6h |
| 193 | 01M5F8CVJYJE11YSJJPQ49AJ3B | done | none | again project should just list projects and not jj workspaces. same fix should be applied EVERYWHERE relevant. | b:cpkg |
| 194 | 01M5F8E58DAYXDFJVWCAVKXAP7 | done | none | i think just 1 click should be enough to "open" it; rather than having to click twice | b:ecgp |
| 195 | 01M5F8FK4ENWYPC68BS3FNWQZ2 | done | none | starting a thread in a project from a backlog item should ALWAYS use an isolated jj workspace | b:b1hw |
| 196 | 01M5FAT1A1PQQNSXW00S42KD4Z | done | none | seems like claude couldnt read my prompt with the answers? and it asked again | b:k2gk |
| 197 | 01M5FCC67DF43K9Q1TGN8KG3M7 | done | none | run Project Checks on a peer host (remote executor per action) | b:wese |
| 198 | 01M5FD2PSPRYDZ6M3E36F10W3S | done | none | it didnt show the "rebased" tag in the thread list despite showing "integrated" in the chat | b:6zdh |
| 199 | 01M5FD7851TD61BFKD8HTN27GV | done | none | it showed the colored dot in the "Done" tab despite no thread having an un-read finished turn (i think thats what it means right?) | b:kksb |
| 200 | 01M5FDDECHGTBQ72JQAN4PAW7V | done | none | seems like im getting this error often enough that it has become annoying; it should just make it work even if it fails the 1st time. | b:s78e |
| 201 | 01M5FDES35A73TK6M9MHCJZ0Y1 | done | none | "Created and driven through dshx sessions create → sessions rename → sessions prompt, because thread_create cannot send a first message and subagents are still failing with 503." http://127.0.0.1:3080 | b:ky5d |
| 202 | 01M5FDREP25AE5DW1Z4YTC3W0S | done | none | Smart backlog resolution when a linked thread finishes (follow-up to b:192) | b:5kh5 |
| 203 | 01M5FDWRE59DDMAN9QA6SV28SN | done | none | Show live background-job and subagent previews in chat | b:8de6 |
| 204 | 01M5FEMNK1PEPV342EFQPTA2P4 | done | none | steering should maybe interrupt job that just waits?? | b:5y19 |
| 205 | 01M5FHMGT3ED93KVE1S72AKMAJ | done | none | is this done & it can be integrated or just failed? hard to tell http://127.0.0.1:3080/?thread=session-f2b61cd7-cc01-4e88-abe9-6a9fa7e9b2e9&workspace=7ab07f52-2801-4aee-be31-0ae83de8797c | b:35xv |
| 206 | 01M5FJ42M12E01197RK8WBD1BF | done | none | Done tab should have a "( X )" based on the new unread stuff there | b:49rc |
| 207 | 01M5FMJQ40SRJK6J10VTBC6C5S | done | none | we need tests with multiple threads concurrently doing stuff, asking stuff, streaming stuff, with/without multiplayers, with some manual interruption and provider interruption (500, rate limit, 429..) | b:2egq |
| 208 | 01M5FMT5EGBYJH3V2NAJXT9HQR | todo | none | use https://github.com/webpro-nl/unbash to properly display bash commands & potentially do stuff with jev on it? | b:xe4h |
| 209 | 01M5FPF8TRZ8877945SW17TD5G | done | none | seems like i cant swap to a different project cause of this error | b:2geq |
| 210 | 01M5FPYSQAWYA2SGEWG7FXTEN2 | done | none | we should use our combobox component here (and everywhere we are currently using a native select..) and also we should default to the backlot item project if any (not sure maybe thats already done) | b:2ghz |
| 211 | 01M5FPZES3YQ8Z182QD3ZMYCQC | done | none | we should have the project name inside of the backlog items cards etc | b:2dnt |
| 212 | 01M5FX18KCZPEH2NYS16P0BHJ1 | done | none | so i just tried to @dsh to fix a backlog item and it did start a thread but it didnt mention which backlog item it came from.. btw be sure to handle the multi-selection (i got other backlog items for  | b:jxmt |
| 213 | 01M5FXC17N4ADJJEXV4929SGB1 | todo | none | Najar saved agents you can @mention (@buyer, @finance) | b:v6eq |
| 214 | 01M5FXC19ERY6KZTVQ0PKYH1GQ | todo | none | Najar attachments (quotes, invoices) need an ERP file model first | b:74z6 |
| 215 | 01M5FY4PCE91G9JRQ92YNFBRJP | done | none | should have tabs/badges to filter search by status (can select multiple) | b:gr5m |
| 216 | 01M5FY668R2HM233TNZ56G25WP | done | none | chat composer should be keyboard accessible so if i press up from there it goes to the closest item | b:qckw |
| 217 | 01M5FY77M6V1S7833PYGHBZCW8 | done | none | double clicking an item from the backlog feed view should make it inline editable for a quick change | b:dejw |
| 218 | 01M5FZDDG4GHPNM3WYMAFK0DZB | done | none | the done icon is not ok; its confusing especially since dshfiles is using the same colored dot. same for dropped. a green check / a red cross are better maybe? | b:q9h2 |
| 219 | 01M5FZED4Z4RT9NAX9HZH2MEF2 | done | none | idk why the bind secret is in the backlog chat composer + the popover doesnt correctly position itself (it goes out of viewport) ensure that doesnt happen anywhere | b:bq7q |
| 220 | 01M5FZMCEF4FW8K5F6ZDSRETBR | done | none | the "start thread" is currently blocking + redirects to the created thread -> it shouldnt be blocking and shouldnt redirect to the newly created thread by default (only if configured to) | b:49ne |
| 221 | 01M5FZVBXPEGJKZXMKK3A5KG2V | done | none | "Done (1)" but there's nothing not seen in there | b:n6m2 |
| 222 | 01M5FZYZNWGS7ACXSE3ABZ1N07 | done | none | i often see threads just waiting like this; is that ok? and if it is; then i think we should have an interactive component that renders a proper timer bar (and it could be interruptible by steering or | b:1pz4 |
| 223 | 01M5G0GS76MS64FQVQG1353C1S | done | none | jj-integration Rebase idle guard should read only that workspace's Sessions, not the whole store fold | b:qnx9 |
| 224 | 01M5G0W6703BBCNEVQD7KS9P1R | done | none | dsh server logs: | b:595k |
| 225 | 01M5G1Z1D46102P5AS64D5Q2P5 | done | none | what do i do with this? its unhelpful | b:a68m |
| 226 | 01M5G2BXA676WH13FNZ69AZ57V | done | none | we should use the image gallery stuff for the image links rather than opening a side panel (tho it could maybe still be possible either if configured that way (not the default) or from somth inside th | b:aw0p |
| 227 | 01M5G2CFKW3THGQ88J5ZAW8QPZ | done | none | lots of failures here. tbh the dsh had crashed but still not sure what to do with that | b:nyd0 |
| 228 | 01M5G2GGPC2CS2BTXV2CFSYA63 | done | none | trying to preview (or select on click) on hover a jj revision from a different repo from the one of the current thread fails; i get that its expected but maybe we could find a way to make it work? idk | b:zzsp |
| 229 | 01M5G2J70X8GFDR3QWAQ2Y6YX6 | done | none | wasnt the thread list items supposed to be keyboard accessible? up / down etc. in all tabs btw. | b:ydq8 |
| 230 | 01M5G36BN9RDTQT820BDVWBS5W | done | none | the remote host chat composer is still very far from being as good as the usual thread composer one. cant we just re-use the one from the usual (local) thread composer for the remote one?? that would  | b:jb62 |
| 231 | 01M5G7GV2FK6J343EW5306TY17 | done | none | the "34 subagents" on top should display "2/34 subagents" instead cause only 2 are running right now | b:s59r |
| 232 | 01M5G7KPZQS3FDP3FJ1NQVW5J5 | done | none | still cant add images etc in the backlog description textarea/reply one. it should be as powerful (handle @ ref, images, mardown etc) like the one from the backlog composer | b:wkwe |
| 233 | 01M5G974B5R91VSQ33FRPWT2E8 | done | none | if selecting multiple threads in the backlog; we should be able to either: create 1 thread that references all of them or 1 thread per item | b:pk7a |
| 234 | 01M5HAKBTC1JJYJ5G1TC9JR2TQ | done | none | that backlog item has been resolved & the thread is settled & integrated; so it shouldnt be in the backlog inbox "blocked" anymore | b:af6t |
| 235 | 01M5HANJX79CFMBH52ZNKQGP4M | done | none | arent we supposed to have a fast mode toggle inside of the model picker? maybe not all providers/models allow it but still i think sometimes it should have been possible | b:1j47 |
| 236 | 01M5HB2FHP56Z3KB5Y80ZKVCP7 | done | none | just tried to @ mention the agent with a reply and it didnt start a thread, why? | b:a473 |
| 237 | 01M5HB6GEZ80A85A7Y5G1EBRMT | done | none | we should use jev to decide if we should start a thread or just answer in replies, based on the user message. we could even send notifications (in app and/or native ones, depending on configuration).  | b:hvg6 |
| 238 | 01M5HB84TP7RCYQZYEFYNMZPF7 | done | none | seems like i got no way to copy the backlog item id/link (like i can with threads). also "run triage" is there even tho jev is disabled | b:12ta |
| 239 | 01M5HBJY2VX8Y2GG3YQY6C35C7 | done | none | when it said "the thread" or "a thread" it should use links to the thread | b:jvak |
| 240 | 01M5HFG1PY107F1G6NW6ZHTD1W | done | none | Memory panel cannot add the first note when memory knows no project | b:x05n |
| 241 | 01M5HFM222V7ABTHZDC7AZ910Z | done | none | Render JJ chat references as native session-reference chips, with titles and hover preview | b:fqt8 |
| 242 | 01M5HRS9C64QG566TWW700M9YZ | todo | none | Idea: 'watch your agents work' animation for subagents | b:m9rb |
| 243 | 01M5HRSN3RKZZARE0BB5A4MJF6 | done | none | Show an agent run as a compact card with live steps | b:0h14 |
| 244 | 01M5HRZ3P88F9YN8X57PK6B1E9 | todo | none | Add an approval screen where the agent stops and waits for the user | b:fkvh |
| 245 | 01M5HSR9CWTT1EAHF297BB92HR | done | none | restarting does stop parts of dsh (i can see the "Reconnecting" stuff in the left sidebar footer) but it doenst seem to ever resume. and the process isnt killed either, and there's no logs in the dsh  | b:r89k |
| 246 | 01M5HVDAVQY6QQQA8DACGTK0NF | todo | none | file s3 + attachment pivot table to different entities + tags + OCR & serialize the content so it can be searched | b:2v17 |
| 247 | 01M5HVQJ20DMG5D6JGC5B045ES | done | none | /project is not suggested and if i hit Enter when there's a suggestion it currently creates an item rather than just autocomplete & insert the highlighted project | b:a51q |
| 248 | 01M5HX823W1CBC09WJP26AMR5R | done | none | creating a thread kinda seems blocking? and when the host machine is a bit busy due to running tests etc its painfully slow to wait X seconds doing nothing. cant we just optimistically submit to creat | b:g7er |
| 249 | 01M5HZ46TXMAKGAT00KCE8Y7PE | done | none | creating a thread (from any way it can be done) from a backlog item shouldnt open a new tab/redirect to the newly created thread unless configured to (defaults to no) | b:zgp4 |
| 250 | 01M5J0PK7A4PW4FTD3Q09BWB3A | done | none | project list is kinda weird it used to be better, there was the colored dot (distinct for each project) + the abs path should be a relative path like ~/dev/xxx | b:dx5q |
| 251 | 01M5J23NGGYDJB4C8VREQ7DDEB | done | none | when making a list (ordered or not) we should pre-fill the newline with the next number or a - for unorederd ones. like codex basically. in all relevant places (thread & backlog chat composer + descri | b:dg2x |
| 252 | 01M5J32YE3PAD7KJ0RSEX13HNV | todo | none | Add drag selection with stacked delete and undo animation | b:cbbm |
| 253 | 01M5J3578RE3KNVMSHYHBV13GV | todo | none | Let agents control the user's own Chrome, like Playwriter | b:43zr |
| 254 | 01M5J3ADMV0MN9P2M32X639SWD | todo | none | Run threads on remote sandbox VMs | b:7ktd |
| 255 | 01M5J3EBX5M9JHW6S1F62EMKZJ | done | none | i attached an image to a reply but it showed inside the main backlog item images; not sure if thats good tbh. | b:c0y0 |
| 256 | 01M5J3GABSYD2DCM93ANYC3V21 | done | none | Restart only the plugins that wait for a Host restart | b:pcfy |
| 257 | 01M5J4BNXT67ZG3P4AWFYWK0CW | done | none | fixed width is weird | b:0r6t |
| 258 | 01M5J4ZRVQA43D2QJMPZ4QH22X | done | none | when a thread is starting we should clear in the input imo (and only if it fails we should re-fill the input state) | b:dbtf |
| 259 | 01M5JT410PF2DT7GYT8E79HGE9 | done | none | we should be able to select multiple projects in here + only show relative paths like ~/xxx/ whenever possible | b:55dz |
| 260 | 01M5JT541GYB0SYFPT5RJ50BH2 | done | none | do we have proper telemetry/tracking for everything ? including accounts/tools & even jev usage | b:nrkk |
| 261 | 01M5JTAYRG0Q9M5GDK1QKVYGF6 | done | none | the backfill should only look at task that are in the inbox/todo lists. the action itself shouldnt be blocking and we should have a way to see the ongoing backfill process. (like a progress bar or som | b:bhfh |
| 262 | 01M5JTP6MF4J3F4R408S6YFGWX | done | none | currently the thread created from backlog items seems to take the backlog item creation date?? thats completely wrong it doenst make sense. like for example here we got threads in the thread list that | b:rdvr |
| 264 | 01M5JYYQSHY10661G7FAJX5TDR | dropped | none | @luna | b:6en9 |
| 265 | 01M5JZ02PEWKFDKEKVXX9VYC0W | dropped | none | @luna fix it . that just happened again i feel like this might just be a race condition? with somth that at some point was supposed to send me a thread then i did some user actions manually and then t | b:92nz |
| 268 | 01M5JZB64FQ5EVWKQ89GAB0E66 | done | none | doing an action with multiple selection should just do it for all of them whenever possible | b:81ym |
| 269 | 01M5JZQ5MQRY9E6EBM0TJKQMN6 | done | none | i should be able to delete (not just drop) some backlog items. cause i made some mistakes and i didnt mean to send some stuff | b:j7e7 |
| 270 | 01M5K1AJ0J4SMQB27JY54ADABN | done | none | sometimes (not always) when i submit a form (last time it happened there was a single question) it closes than flashes back then closes almost instantly. seems weird | b:ktqq |
| 271 | 01M5K2NP688Z4NVDWMPKH98SRJ | done | none | the backlog search should keep the current view (like if im in the board then it should just filter the items seen there) rather than always go to a search view. tho we should be able to go to the sea | b:c03e |
| 272 | 01M5K2Q08CNVNJWH2QS4ZEGNE3 | done | none | we probably can skip calling jev to decide stuff when not needed like when the choices are obvious. ex: if a project is already set then no need to ask jev for which project it belongs to, etc etc | b:xgmy |
| 273 | 01M5K2W4CVJ9YD353N4MMYWT70 | done | none | starting a thread from a backlog item: | b:keyc |
| 274 | 01M5K2XHNF14Q0EEWCTTVWK27S | done | none | wrong style on before/after the link it should be like usual text instead of reserving lines just for the link | b:r9pj |
| 275 | 01M5K2Z3WFRCF5RHYM4Z8XJCFP | done | none | seems like i cant select multiple items from the backlog board view (with the usual shortcuts) | b:trkp |
| 276 | 01M5K3BRCPARRGN7XJ2A1942J6 | todo | none | Show an agent queue view with waiting and running work | b:5x6y |
| 277 | 01M5K3C4VXXJCFJ2MG8KNM8MWB | todo | none | Idea: interactive live trace waterfall for agent turns | b:f4d0 |
| 278 | 01M5K3G1V56E25QDNZQW81S1PY | done | none | inspect competitors/alternatives and see if any SKILL or lines from their AGENTS.md could be useful & relevant for us; either as-in or adapted to our dshfiles | b:fdt4 |
| 279 | 01M5K45KA64354PQCC593Q6CTV | done | none | the auto-filled ordered/unordered list item mostly works but it inserts an extra "newline" that makes the user going to type AFTER the next (pre-filled) row (see in the screen instead of being right a | b:k2ht |
| 280 | 01M5KXYWVPRZTPB85NY9TQ5DFZ | done | none | missing a "resume" button here i think | b:zwtj |
| 281 | 01M5KY6VF7N0PXYPGX1EHGHTXC | done | none | bug timeout (here and other places last night) | b:d69r |
| 282 | 01M5KZ8TR4QF3K5YJ0JW4G4X4Q | done | none | the thread "i was working ..." doesnt appear in the "Done" group despite it configured to; i only see it in "All threads". i think thats cause "turn finished" state is gone after reading that thread ( | b:tz9x |
| 283 | 01M5KZBK1G1A4S172MPEVTT7PB | done | none | "Done" still has that red colored dot despite nothing being red in there but actually the issue is that we dont correctly show the interrupted stuff in the "Done" tab here. maybe currently only 1 tab  | b:5tgh |
| 284 | 01M5KZYQMSGSFZDVYDHDCJ59S9 | done | none | memory popover a bit wider + smaller font size | b:6b4a |
| 285 | 01M5KZZDZC1JPZ31Z5NZ0WJSHF | done | none | still getting this issue | b:jx76 |
| 286 | 01M5M014AJCZJQ9XFT5JR52EN4 | done | none | - the working tab includes stuff that are not working | b:qkfw |
| 287 | 01M5M3583EB8YMGGQ9FBJQBWXN | done | none | need a /settle command on chat thread composer | b:nm3f |
| 288 | 01M5M370KYD0XVQXVZP64ACYYW | done | none | settle should also be in context menu | b:p6t4 |
| 289 | 01M5M3H6JW3A9MY3YASSV29BW5 | done | none | resume button wrong style | b:afke |
| 290 | 01M5M3JAX24RPH3CAV3TG4N4ET | done | none | currently we have this: | b:9et6 |
| 291 | 01M5M3ZWYS4781CPQ7XBJH57YG | done | none | we used to have a way to get rid of a thread from here i think? or maybe that was for another group? but yeah we need it here as well. like if i dont wanna resume i just want to let it go & move it to | b:b217 |
| 292 | 01M5M41PFECF6TP7F8717BVR54 | todo | none | broken workspace stuff | b:crg2 |
| 293 | 01M5MD8NCB4CFAXXP6M3CDXP7Z | dropped | none | agent trace waterfall animation https://x.com/componest/status/2113587552385155309 | b:3b8s |
| 294 | 01M5MDABGNKYQF51KT0B7Y7NDS | done | none | playwright issue page.route() bust cache https://github.com/microsoft/playwright/issues/22865#issuecomment-6357778607 | b:73vw |
| 295 | 01M5MFGRQ0MFW220XEVMF7W4ZM | done | none | Explore a compact agent status card | b:qmz8 |
| 296 | 01M5MHKFWZWPAGYEJXCYR5F5ZT | done | none | just tried to select multiple items form the backlog board view (from the dropped columns) & tried to right click perma delete and it didnt seem to do anything, tho the dialog closed quickly. meanwhil | b:mjc2 |
| 297 | 01M5MHP8HXQF43FJ6WRGRACEJY | done | none | backlog inbox items seems to sometimes be shown multiple times | b:4zce |
| 298 | 01M5MHSMMXWHB586W0C1WTQRV1 | done | none | ensure that the OTLP stuff are properly done & spans correctly added whenever possible. maybe we should have a traces plugins showing our dshfiles traces/spans now? if yes go ahead. like a very lightw | b:agj6 |
| 299 | 01M5MMH9G5GPTSD6ESJ3PKPW9H | done | none | OTLP and traces (investigation only) | b:q4bm |
| 300 | 01M5MTSN57YT2EA94BDWEPA4CN | todo | none | Allow mentions and attachments in question answers | b:crvr |
| 301 | 01M5N85FXPS112YQR3GBFY9VT0 | todo | none | mcp tasks elicitation / mcp events https://x.com/ClaudeDevs/status/2113698001889927608 | b:e5q7 |
| 302 | 01M5N8PGJ2ZJ1HJ9DM0V88Q0W3 | done | none | resume button style still not ok | b:pf30 |
| 303 | 01M5N8Q8ZT0XJ7JM1VPA2ZF7E0 | done | none | i should be able to click on the project to change it (just like any other combobox or popover we have!!) | b:27mv |
| 304 | 01M5N8S1Z9DMQ8N6KXPYSAA5JS | done | none | clean empty ancestors should clean the empty revisions that i see in that screenshot | b:rg43 |
| 305 | 01M5N9QHH1QE202JZZ2262M6X3 | done | none | popover content gets cut off | b:4vhp |
| 306 | 01M5N9SYY7NY0PYKVA4V47F6A0 | done | none | i should be able to click @luna (or any agent, any project ref, anything basically) and have a popover content showing a preview of it is etc. | b:97dd |
| 307 | 01M5N9Z5651MBCXHQE3MRA11K9 | done | none | hard to edit description when there is none | b:qg5v |
| 308 | 01M5NAJZ060F5BVKFKWW635YMC | done | none | do we properly track all the commands we run? all the tests we run? can we make a UI panel that shows the distribution of time spent per command / where most of time went / which commands were used mo | b:18vg |
| 309 | 01M5NAREPT5N303Z9QHTWMAA7S | done | none | i dont even see these sessions anywhere = i already dismissed them somewhere i think so i dont need to see them here + we should display the session title date project etc otherwise its rly hard to kn | b:tsjj |
| 310 | 01M5NC2FMXX4SMQK69ZRSBW7DC | done | none | i still have threads that show in "All threads" that are inactive (and that i already have read before) that i cant find in "done" (i should) -> that was fixed by adding "Not running" to the "Done" vi | b:th2r |
| 311 | 01M5NCFNDB48HY0WYG7XV9WMNQ | done | none | how come the button "integrate in main" is faster to load from the header top right vs the one in chat? the one in chat should be faster | b:8c7r |
| 312 | 01M5NCM1Q6S8879RT2PDPAKW1W | done | none | once a thread has been rebased & inactive for more than 15mins we should automatically clean it up (delete jj workspace etc) | b:s7hs |
| 313 | 01M5NEM9SWGCNN1ZZJW4RQQF04 | done | none | after a restart i get this; which is just useless cause i dont wanna select another repo; i just want this error to be gone & the data to be properly refreshed without any user meaningful interaction. | b:x9td |
| 314 | 01M5NP9470Y5DSSJJSNRYR0TH9 | dropped | none | this error keeps flashing like it just doesnt stop | b:reje |
| 315 | 01M5NRS0FRPZB8RC9Z91NAEJV8 | done | none | claude extra usage | b:h7hs |
| 316 | 01M5NW1GX7JD1WEZZ8D0VMZCV2 | done | none | need a way to copy an item as markdown | b:tg8e |
| 317 | 01M5PXS7W8GV89SC8KJF8TKMJP | done | none | i forgot there was automated reply now so i was in the middle of typing an answer ("@emi go") and then when i hit submit the agent reply came (using the start of my message!) AND my own afterwards. wh | b:ede4 |
| 318 | 01M5PXW00NH414FH0XXYBRGNK8 | done | none | the right panel should be fixed i think cause if i scroll on the traces main view then i cant see the details on click | b:220p |
| 319 | 01M5PY1Q9V7XMN2TNJ6XP7PA68 | done | none | when an agent is replying in the backlog item we should display a "Thinking" or ". . ." (animated stuff) just like in a thread chat cause otherwise idk if an agent is going to be replying or not | b:z7hz |
| 320 | 01M5PY2DYCYF6CT7XW94GJJC36 | done | none | seems like i cant reply to a backlog item with just an image; thats not ok | b:mckt |
| 321 | 01M5PY3G69V2H7AEXFBYQP74Z2 | done | none | twice i've been trying to reply in a backlog item with an image and twice it fails; tho it works just fine when adding an image to the initial backlog item creation | b:zt57 |
| 322 | 01M5PY59W5DX0P979GWMFTRZGB | done | none | b:320 should be a reference link whenever possible; add an AGENTS.md rule and assess Oxlint enforcement | b:nnbj |
| 323 | 01M5PY7T20NS61E2DDZAXDDG9J | done | none | we should have a bit of vertical space between the reply & the last answer in the backlog item replies + we should be able to edit/delete a previous user reply + the replies should be keyboard accessi | b:ygz6 |
| 324 | 01M5PY9E9X6VFWQNKK9YYJ2RG1 | done | none | the `@{agentName}` still are not using proper link ref | b:b6x2 |
| 325 | 01M5PYA8DNYK97APGVFA2EVJ48 | done | none | in the backlog item when running, thread title on this banner should be on a newline cause it just looks weird | b:azem |
| 326 | 01M5PYCA0DJC6N3DZZ7Y0B59FB | done | none | whenever an automatic triage / suggestion etc basically whenver there's somth ongoing we should have a slight loading/ai indicator (that shouldnt cause a layout shift!!). this example is from the back | b:aszw |
| 327 | 01M5PYKDM7SCX0FYFCTNNZ8586 | done | none | here in the relationships that backlog link is indeed working but ideally: | b:r36n |
| 328 | 01M5PYQ4RMF2KN8PS96RR9GBFN | done | none | - i used shift to select multiple items but it selected text. thats fine imo for the default behaviour BUT: | b:4gng |
| 329 | 01M5PYVA3VNKGB3GS7MNQQM112 | done | none | clicking away (on no other item; like on the bg on left / right) maybe should unselect the current selection? idk. do w/e linear does. | b:bng5 |
| 330 | 01M5PZ7ZZQ37BXH2RAB77Z9AAR | done | none | i need a way to mute all the notifs sound (but not change their actual config) like its just somth that i want so i can watch a video for a while then i'll unmute. i think we could have a button to do | b:gjqn |
| 331 | 01M5PZ8XG388Q9XP5SHBEF38K4 | done | none | i dont think system notifs ever worked. we gotta fix that | b:1ts2 |
| 332 | 01M5Q6VE4FA4EX4VD87174P3Q6 | done | none | the workspace name should be right next to the project name in the thread list | b:wrqm |
| 333 | 01M5Q6XZMV5BVWGESX3HZ8T1HQ | done | none | when a thread workspace was removed (cause already rebased/empty) we should open the jj graph onto the project (here that would be dshfiles) instead of trying to open a removed workspace folder | b:mnt7 |
| 334 | 01M5Q763AFBSAVBM9DSBP8ZVJZ | done | none | i just updated an inbox item in the backlog and it did a reset for the whole column scroll back to the top | b:x18v |
| 335 | 01M5Q78K9JR2N2ZTGZWRK48MFV | done | none | when i move a backlog item from one column to another there's a style issue where they all overflow outside of their columns max size for a very short time then it goes back to fine when the animation | b:6fjn |
| 336 | 01M5Q8V7ZDKHJSF95ZJCAXEWS6 | done | none | the "reload to apply updates" should instead say "Restart the page to apply updates" and it should be right below the "Restart DSH to apply updates" | b:h9r3 |
| 337 | 01M5Q8XQ4NHW4PRV227RQSYCTD | done | none | x scroll shouldnt be possible in these backlog board columns | b:9q7v |
| 338 | 01M5Q8YSBXD733249KWF7Z0359 | done | none | the "integrate into main" banner was still showing for 1 or 2s before going away (correct, as we can see in the thread list it was ALREADY rebased) | b:srhp |
| 339 | 01M5Q90QA9CGSFJEBW1GFC9XFT | done | none | batch workspace/revisions cleaning rather than sequential? bench/measure if better & if yes then do it for our jj plugin | b:xx3q |
| 340 | 01M5Q93Q9B1PQ2MFM6KT8TN71F | done | none | when updating (adding new feature, bug fixing, etc) a plugin we shouldnt be running the full suite by default; only the tests that matters. that will make the feedback loop much faster. agents.md rule | b:vrgj |
| 341 | 01M5Q948MJ9Z07SPJZY7KQXHQX | done | none | use jev to determine which tests to run? | b:16vv |
| 342 | 01M5QA3903Y2XZ2PVJKC7X11ZY | done | none | this diff base stuff should default to main i think. configurable ofc. | b:3tr2 |
| 343 | 01M5QA6BT9X9DWFAGVMD3YDXH5 | done | none | the memory panel "All projects" combobox should only list actual projects rather than thread no? | b:m917 |
| 344 | 01M5QABKHRYJSNM8BY6AE8FNKM | done | none | we should have a way to "clean" the memories a bit. could use jev. this should go through each memories & see if its still relevant, if not we should archive it (not delete; so we shouldnt be able to  | b:zk12 |
| 345 | 01M5QBFCV1B8WX8YHXZTT9PJSP | done | none | show number of revisions vs main in summary? | b:1ksq |
| 346 | 01M5QE7NW11FWM2P7MT7HAJATV | done | none | we need to make a pool strategy for the host machines and we should have a way to select "auto" as host so it auto-distributes the thread to load balance them based on the available host resources (ra | b:38mj |
| 347 | 01M5QF1KT3WNBTPX74S8F4V629 | done | none | thread custom tab "Requests" with what we already have in another panel but scoped to the thread only, to add after "Traces" | b:vj2p |
| 348 | 01M5QF2CXMWQ47QRV94GXH0TGM | done | none | notif are bad we should be able to configure where they spawn + a way to dismiss + configure timeout | b:6bsq |
| 349 | 01M5QF3D3P8BE954AXP0CFDM1R | done | none | just like we want a "mute" button (for sounds) that we can enable/disable easily; we should have a way to do the same for notifications like a "snooze" / "silent" mode | b:8qae |
| 350 | 01M5QFB3VJY9PA70QTYVAEWC3W | todo | none | Plan one unified user experience for all dshfiles features | b:j00b |
| 351 | 01M5QFHPT3CRZC4HBCTS3BVAM3 | done | none | we should be able to re-order left/right or hide some columns (just inside of the thead board view; it shouldnt affect the sidebar thread list view) | b:rbew |
| 352 | 01M5QG93CEMWD09HNPD9G0P736 | done | none | we should have a way to automate this like every hour or so (configurable!! could be a checkbox in that dialog or idk somewhere else if u think its better) it should just check if there are stuff to r | b:0qcz |
| 353 | 01M5QGPDH0J8V3AREXHD8703NP | done | none | why is that "working" thread in the "gone" tab that doenst make sense | b:v2fb |
| 354 | 01M5QGXM6G5N46NKPJC9RQVQ8F | todo | none | Command palette content search can miss a message that was just sent | b:7wvj |
| 355 | 01M5QGZXVM9AGRM5RBXSVR6GD0 | done | none | why doesnt this workspace come up in the list of safe to delete? its been integrated for 3d now apparently | b:xv7c |
| 356 | 01M5QJVD4VRAJE4PPHJ3ZNAPXH | done | none | host fleet resources visualization | b:aya8 |
| 357 | 01M5QNV8BKQBNAKS7YDEV55VVD | done | none | seems like there's a limit on the number of characters stored in the title and that is horrible cause the truncated characters were not saved AT ALL in the description or somth its not just "hidden" i | b:3c9f |
| 358 | 01M5QT47YAT4NYD86FRVDWWW3R | done | none | the current edit/delete buttons on user replies in the backlog are not ok; just do it like linear does. | b:d2r8 |
| 359 | 01M5QT7PCVFPKSZ0DR8Y1TX3HT | done | none | Design an evidence-based weekly DSH self-improvement report | b:g5rf |
| 360 | 01M5QVD3RE3VMR9ASSVD4JWKPM | done | none | the workspace name appears twice here; just once is enough imo, get rid of the one next to dshfiles i guess | b:1era |
| 361 | 01M5QZY4FD4R1TMHY4WFWBTWJ3 | done | none | the bug where a thread is put in the wrong group when grouped by date, due to the backlog item creation date, is still there | b:tra0 |
| 362 | 01M5R01KJGTX8PFK95ZFXNXB8K | done | none | we have auto-filling for lists (unorered + ordered) but we should do it like codex: when typing "Enter" key rather than continuing to fill the list at this point -> we should get rid of the last item  | b:sr9x |
| 363 | 01M5R07VAFF21A04FJ35QBHD6N | done | none | fix system notifications (not working atm) | b:kvtm |
| 364 | 01M5R1KX4CWC6G1G32CS74S8G1 | done | none | bug remaining % not refreshing, age 1h+ | b:h0q5 |
| 365 | 01M5R2RRDJVW9PHNWQ5PC3SQJK | done | none | adding an image to the backlog item replies still doesnt work -> "missing image" | b:nr0h |
| 366 | 01M5R3DQ0ASX1P2CS894K6SBNN | done | none | adding a project reference looks very weird after "submit" like to use it in the backlog item input | b:d28x |
| 367 | 01M5R4KA644CDDBCZM270BZF16 | todo | none | Test important skills in fresh sessions | b:bpzy |
| 368 | 01M5R4ZWY8J91AHZSJP3J8Z10D | done | none | trace link/button is just weird here, it should be on same line as summary from agent turn i think | b:gz3d |
| 369 | 01M5ST8BE9QMYEMZYRYPXJT17R | done | none | the "settle" button be available (from the integrate banner) when the thread has already been settled | b:43ns |
| 370 | 01M5SX8VK0NT2BTPWMQXYY147D | done | none | thread content search is still slow as fuck & the title is shown twice + we need the date + should exclude subagents from the search + should better display the project + status | b:s1rk |
| 371 | 01M5SXC07JBFWFP1G1NEG2TV92 | done | none | no need for the abs path + should include the date + status | b:91fj |
| 372 | 01M5T05TCVFQ79289931GV04WT | done | none | a way to export/import threads. so i can give them to my coworker that has a machine very different; it shoulnt matter as long as thread messages/attachments are there. | b:cm8g |
| 373 | 01M5T1EE32SG7ZFDMTB58C9ZJ9 | done | none | Workbench as the main view: dockable panels for anything, slot-compatible | b:gcw1 |
| 374 | 01M5T4ZVKJA7CETVZ2F9VJWJZT | done | none | empty workspaces should have a different bg background so its easier to see | b:98nd |
| 375 | 01M5TBKDS8KRS8YQ177VZ2Z2NG | todo | none | finish this http://127.0.0.1:3080/?thread=session-81f30bb2-29cf-46b3-bac6-3fad648523b8&workspace=7ab07f52-2801-4aee-be31-0ae83de8797c | b:njv1 |
| 376 | 01M5TD24T0GWZ0XDBQ4Q7XQ1YD | done | none | proper session/thread ref even in chat composer instead of raw text | b:x3mj |
| 377 | 01M5TDS6CME94GTYK4W1WG5GVF | done | none | look at t3code & other competitors latest releases & see if anything seems relevant that we dont have & should have | b:c5wq |
| 378 | 01M5TDSN07X49KDFBEZ2TGDBPM | done | none | look at t3code & other competitors optimizations & see if anything seems relevant that we dont have & should have | b:sm8p |
| 379 | 01M5TDX5QH9K7N8KN280RR4AMQ | done | none | cant rm workspace | b:018h |
| 380 | 01M5TE13044Z5NYGZEK5Z8CPHW | done | none | differentiate main@origin vs main | b:89n4 |
| 381 | 01M5TE6598EYBDPYN4E9TCT77R | done | none | mark all as read/unread should use a single request | b:xs49 |
| 382 | 01M5TEABYBSZC9YWTCM12SMH85 | done | none | opening pulls.review should allow selecting a project + branch/workspace rather than just fail | b:qhcn |
| 383 | 01M5TEB139KT00GV77TBC0RB7T | done | none | the attachment image ref being in the chat composer should ALSO be the backlog chat composer (and all chat composer!!) | b:60jy |
| 384 | 01M5TEC107WBS78A8KK6AW72YD | done | none | i just got an alert for a "agent turn over 15mins" but it was on a non-working thread.. so false alert. fix the detection | b:a7aq |
| 385 | 01M5TEHPPNBBJB4QFK5VMX221D | done | none | annotation should use inline @ element ref rather than only being in that annotation popover. so it becomes super easy to reference them in the prompt itself. | b:3dma |
| 386 | 01M5TEJZMRG9TTSHY4R09XZMJD | done | none | Expose element annotations in every composer surface | b:y0z4 |
| 387 | 01M5TQ5SFEJNN581AF00PJ11SP | todo | none | run perform opti again on dsh | b:mf5w |
| 388 | 01M5TQ61FZ0ZD2VAE26BJAAB2D | todo | none | Compact the conversation context in the background | b:b7jw |
| 389 | 01M5TQ9FKHY278G062ZK01SKQR | done | none | get rid of "0 thread workspaces removed" when 0 | b:e1f7 |
| 390 | 01M5TR9KGARM6YBCGY0DB6XJ64 | todo | none | Idea: request-log plugin to inspect page-to-Host calls | b:wzpr |
| 391 | 01M5TV0J8GC40MH540JEQ7SNRY | done | none | bug revision graph api payload exceed | b:9j80 |
| 392 | 01M5TVPMA2DK6Q3K8QVG9ZA7QA | todo | none | Let the user stop a long wait on a background job | b:8y8e |
| 393 | 01M5TVS141QN1FP725QPJNAGKQ | done | none | Batch quota-forecast history reads within the API cap | b:ew1d |
| 394 | 01M5TVY169YEJGDAV6626SM6XS | done | none | review should have all files in a single page where i can just scroll; i shouldnt have to select each file 1 by 1 | b:cwps |
| 395 | 01M5TW056ZGM924KWB5D3HHM4J | done | none | editing a backlog item reply should allow editing the image -> basically it should pre-fill the rich composer with the reply stuff | b:g3w6 |
| 396 | 01M5TXDAPQ648AZFVK1G0WMR48 | done | none | agents.md "after changes, test. reply = ≤8-word bullets (✓ tested x, ⚠ bug a.js:9) + ```diff: verbatim key logic -/+, ⋯ L1-9: names between. ask last" | b:pngj |
| 397 | 01M5TZS2MG9S1EGNCYM4M782DB | done | none | agent communication useful? or delete? | b:96sh |
| 398 | 01M5VVY5WCXNYPGDT60GW1FREQ | todo | none | Add a weekly activity feed of moved and finished tasks | b:aztg |
| 399 | 01M5VVYRJVC7YRNDB1Z58107NH | done | none | Show package.json changes as a table of dependencies | b:y7gz |
| 400 | 01M5WYQV902M9ZKK8CJSKF1C5R | done | none | starting a thread from a reply is kind of a mess right now: | b:1kmw |
| 401 | 01M5WYWV01KVP3A97JRQHG9S4Y | done | none | image ref after submitting doesnt look ok; should use the markdown form kinda like this ![image.png](t3-context://v1/image/image_fcec7bda-144d-47ec-a492-411a670e5a62) | b:j1gc |
| 402 | 01M5X3H8TDPM2M5FTTERTB0EEW | done | none | easily drag/drop workspace onto another revision; even if multiple on same | b:aafs |
| 403 | 01M5X3RY5ED6S02JPG91MZ8Y5X | done | none | false alert | b:hrm9 |
| 404 | 01M5X5N3EBHEQNDJM313A15NRY | done | none | its rly unclear what we're waiting for; we should have a better way to show what is being waited for | b:7vzp |
| 405 | 01M5X5Q0DMMH4ZTBQAF8R5ZFZ6 | done | none | Model picker shows "session/not-found" error | b:2p26 |
| 406 | 01M5X64NXVHF3A59JAVDBJD42J | done | none | tried clicking on the thing on top of chat composer "@ vs chore" | b:vw41 |
| 407 | 01M5X9BARP6NFGS340VAS1QMZP | done | none | thoughts duration + timestamp like tools | b:e3db |
| 408 | 01M5XA260SYQBPV4CQ0P2VJ1JS | dropped | none | background compaction https://x.com/Neriousy/status/2114396202062242087 | b:chjj |
| 409 | 01M5XA2FDA5N4K8TXDKC43KFN7 | done | none | proper handoff when swapping to a different model or acc | b:0w2b |
| 411 | 01M5XCE1CRXGF3A8G5JGVBTVQB | done | none | couldnt resolve this thread mention | b:my3e |
| 412 | 01M5YC5E78YW6KCZM3P44NZ1T0 | done | none | queue refs rendering | b:tcfx |
| 413 | 01M5YEFEW5G4ZHGT1RRHWRCRS4 | todo | none | bug spam get-session | b:p80e |
| 414 | 01M5YFGJ1Q9TYRTJ1V3XXHAZ4Q | todo | none | Najar v2 — real fallback model in production | b:pyh1 |
| 415 | 01M5YFGJ4R6H9JDCNZJRRB8T4F | todo | none | Najar v2 — edit queued messages with the full composer | b:yrge |
| 416 | 01M5YFGJJX88R3B6R4EAVWDKT8 | todo | none | Najar v2 — permanent thread delete (deferred) | b:p73z |
| 417 | 01M5YFGJS2S8E2KBGSH7JD6VHE | todo | none | Najar v2 — keep @mention chips in saved composer drafts | b:wq5c |
| 418 | 01M5YFQVW2AYZV47J9HSAARJVZ | todo | none | multiplayer presence -> {User1}, {User2} is typing . . . & anything else missing on multiplayer? | b:ba9d |
| 419 | 01M5YFR6RM5T0KQ3ZXE4MCRRQ8 | done | none | Allow deleting manually added models from AI Accounts | b:89wf |
| 420 | 01M5YG9TBZMTE828HK9F96C352 | todo | none | Show a merge card with history and checks in the thread | b:wbg6 |
| 421 | 01M5YGAMKQSDKRWE89KQ2HJY9V | todo | none | Replay an agent turn as an animated trace timeline | b:p624 |
| 422 | 01M5YGB3PD8DBE9YVBDNKSGXG6 | todo | none | Score the DSH UI against reference apps with a review subagent | b:ty3b |
| 423 | 01M5YGBC85ZMKP191D2JWGJF3E | todo | none | Idea: activity dock for one thread | b:3j2q |
| 424 | 01M5YGBQ67TYVBS9CFHKHZD8WM | todo | none | Add a step-by-step walkthrough for toolbars and new features | b:sczb |
| 425 | 01M5YGCR9X8VTAY057KV34MFW6 | todo | none | Show what the agent understood before the prompt is sent | b:238k |
| 426 | 01M5YGD96MMBR0Q1SC4PC8ZC4W | done | none | ai spend map https://x.com/shuxer/status/2113998755133378672 | b:362g |
| 427 | 01M5YGDJ5HHF0S1W55B74W4D4X | todo | none | Show automations as a routine list with next run and run history | b:r90f |
| 428 | 01M5YGEJFWAZQ12H5VX2J4GRKZ | done | none | agent timeline component https://x.com/componest/status/2113186952224850382 | b:v68q |
| 429 | 01M5YGF6HYGQ10YRNNSZ44V54W | inbox | none | access settings animation https://x.com/PostiauxCharles/status/2113200319610122353 | b:g1tn |
| 430 | 01M5YGFMWWNY57E35D291DP1Y6 | todo | none | Animate the steps of a running job, like a release pipeline | b:zppd |
| 431 | 01M5YGFVJBCYTKXXWR4DKPW2ZA | done | none | agent credits usage https://x.com/PostiauxCharles/status/2112882320978104612 | b:9nh1 |
| 432 | 01M5YGG7AZQBBV2J4S0T1B52CV | todo | none | Improve the trace waterfall with a summary header and span details | b:xgk3 |
| 433 | 01M5YGHKJKREKH417TNGJTP9Z0 | todo | none | najar turn off warn rules in CI to go faster? https://x.com/kurtextrem/status/2112551914369917006 | b:f5j4 |
| 434 | 01M5YGKF2R8D5N3ZQFPX1N3T5D | done | none | should have a super easy way to add a project on a remote host (screenshots from t3code) | b:hqcn |
| 435 | 01M5YH0W91V1GWG30083CEFGCP | todo | none | Najar v2 — follow-ups after widgets, interactive forms and page contributions | b:kz18 |
| 436 | 01M5YJMYRA1A9Q4FPRENSS2WNP | done | none | Najar v2 — remaining multiplayer gaps | b:jzwc |
| 437 | 01M5YPYEDBSXCDP0G2CZDJCNAD | done | none | gallery plugin to swap to different images with left/right etc with the thumbnails at the bottom like in the other places | b:ydvt |
| 438 | 01M5YR1EW4D8FV0DTFJN3DHWWS | done | none | make agent replies (or long text overall) easier to read: proper markdown format with newlines etc | b:nedn |
| 439 | 01M5Z4S3G8YYBZTM6XFZYZ5ER9 | todo | none | Add evals for agent tool descriptions and cut their context cost | b:q7w2 |
| 440 | 01M5ZJ3PYYBSBCJZS3G2ZH3Z9T | done | none | dont open link directly, instead have a small popover with stuff like "click to open in browser" and "copy url" | b:eb5n |
| 441 | 01M5ZJ7HK6YHQ5MPPRN1A3NZHP | done | none | image gallery plugin for read image tool so we can remain in same context rather than opening a side panel | b:ncmr |
| 442 | 01M5ZJEGZEVVGA17P1TC96TZP5 | done | none | should have actionnable fix. btw add that as a agents.md rule; whenever showing a warning/error we should always give the user a way to fix it. | b:rcvt |
| 443 | 01M5ZJFT3NM0TZH2XBNHS7ACPW | done | none | copy ref link button near pin/ai stuff (or bottom right? w/e makes the most sense) | b:dmwb |
| 444 | 01M5ZK0ZWDTK8V4PAY7H2JA476 | todo | none | Compare dshfiles with Kiroshi and list features to take | b:btj0 |
| 445 | 01M5ZN7TJF9MBEXVDV510VKQ1E | done | none | display estimated cost like in other places | b:74bv |
| 446 | 01M5ZRJ0XQ8N58WBRG25X2GBTN | done | none | investigate opencode codebase, see what we lack, what they do better and how we could improve ours. same for t3code, codex, claude, orca, etc. | b:k6hy |
| 447 | 01M5ZT6NW4GZZFXWQDRDR4DHEV | done | none | bug after selecting a model | b:h6a2 |
| 448 | 01M5ZWQ76W197SXRM32PSQGGN0 | done | none | image ref better display in message | b:1bkf |
| 449 | 01M5ZXD5FAMTNFARYVN1GWQW9K | todo | none | home infra tailscale acl policy | b:8n0r |
| 450 | 01M5ZXGNAVJ1ZGBEHJKNX6AA09 | done | none | Measure and speed up the "@Mention thread" tab action | b:y74p |
| 451 | 01M5ZXKK3Q07TZX60G4ETNRVTP | done | none | just tried to use the pulls.review plugin again and got this issue | b:2yrg |
| 452 | 01M5ZXMN0P5Y41CFHCFKCC2ZTZ | done | none | Rename pulls.review to "diffs review" and improve its revision graph | b:xeez |
| 453 | 01M5ZXQ5HEK1WHZEP4F6N53F8E | done | none | choose between drafts vs prompts, which one to keep. probably not both. | b:t4h0 |
| 454 | 01M5ZXQDQ53AEX6WHQ25E87G1R | done | none | should be easier to add a new project | b:b8js |
| 455 | 01M5ZXSK5W37KPW7YYQAARG4DJ | done | none | bug on replying on a backlog item cause i dont have main; tho tbh i didnt even want to start a thread with that reply; i was just adding context.. | b:0rt1 |
| 456 | 01M5ZYQV37K9RMPCZ7FC8H611A | done | none | issues when main branch doesnt exist | b:3dv9 |
| 457 | 01M6013G4R3DV0JTZ9ZMPP4Z5Y | todo | none | Compare model-driven in-place compaction with context-compaction | b:bphw |
| 458 | 01M6016QCZDA2PVAKJ98ZPFGS1 | todo | none | Show a checklist before a thread lands its work | b:qztg |
| 459 | 01M6017GAHCA55XM6XX9HFW35Z | done | none | another issue cause of missing main branch | b:d6ze |
| 460 | 01M6019P4F16YQD1GH44H5G48T | todo | none | Add a daily digest report for each project | b:d1yg |
| 461 | 01M601BNEKGNXHYEB21TM4SST9 | todo | none | Show contributor avatars on the revision graph | b:c54m |
| 462 | 01M601DX2HGSG4VVY8QYV9V7KD | done | none | remote update dsh on different hosts across fleet of machines https://x.com/theo/status/2115231478686826986 | b:r69z |
| 463 | 01M601G8BEMSW83YN3F0D2TV6E | todo | none | Add a persona-based QA workflow that tests the DSH UI | b:9ew5 |
| 464 | 01M6116J13NW479ZSX1W7V5A66 | done | none | nixfiles | b:j3ca |
| 465 | 01M6117ZY5WYA6EPKHCQEEWX1A | done | none | should be able to "remove" a project (as in, not have it in the selection, we dont want to delete the project files itself) | b:teqg |
| 466 | 01M611HSYRK6WAZVY93PJSCEPD | done | none | fix pulls.review -> should be easy to show the diffs from any thread even if the workspace itself was deleted | b:54c0 |
| 467 | 01M612DVB67Q5XY9XVA2ZABPP5 | done | none | pulls.review another issue when clicking on "@ vs main" | b:3t8z |
| 468 | 01M612ZMM4XYCVASBN2HHE449X | done | none | after a workspace has been removed; we should refresh the list (at least partially) so its gone rather than leaving it here | b:gwd7 |
| 469 | 01M613TVP2CYPQ26VB027631TZ | done | none | Unchecking the workspace checkbox shows "signal timed out" | b:1rg5 |
| 470 | 01M6142ANKFHSMBR9Z3DXDNF34 | done | none | once a thread workspace has been removed it seems we cant review the diffs anymore; thats not ok. perhaps we should store the revset (with the persistent jj change id so that even if rebased etc its s | b:sem0 |
| 471 | 01M61433Q2EBTMNHM1A562D9QG | done | none | got this issue; we should use the thread project by default and then fallback to others i guess? idk | b:r90m |
| 472 | 01M61BBTZ1V407FXQJ67E8XB9N | done | none | should be able to settle a thread from here | b:r74k |
| 473 | 01M61BS5GP3AFYZKPQKFEQQ35Y | done | none | command palette -> selecting "use dark theme" again while already on dark should switch to light, & same in opposite direction | b:j5j9 |
| 474 | 01M61BVY2W2BSX3T3G4419484T | dropped | none | error pi ai overflow context http://127.0.0.1:3080/?thread=session-fa7fc099-47d3-4922-b603-986f90853c19 | b:2tz8 |
| 475 | 01M61DNCGA0N9A8TT4AGY31F5H | done | none | refacto clean up workspaces dialog/popover | b:qzm1 |
| 476 | 01M61DYK1GSS6QQFDN5367GK8T | done | none | agent work components https://x.com/shedsgns/status/2115307573553647878 | b:tpnh |
| 477 | 01M61DYWFJHR58CSH6WH2VY9Y1 | todo | none | Explore a node canvas for the thread composer | b:814x |
| 478 | 01M61E2839QTH89B5PBYWR5P0F | todo | none | Show which model answered when the fallback chain is used | b:7w1w |
| 479 | 01M61E35RVF77F6F7CCQWEJFSM | todo | none | Let an agent download a video from a web page | b:e2f0 |
| 480 | 01M61E67WEQHF48V0N64RTB6M8 | todo | none | Idea: choose an agent and model for each feature, with fallback | b:nf00 |
| 481 | 01M61E8TC3EETR6PV1K6B2KZAG | todo | none | Add host selection to the MCP endpoint to control a fleet | b:b042 |
| 482 | 01M61E9AYRM4EAX0AF8HZ5013S | todo | none | Let subagents run on another host and show them as children | b:zdft |
| 483 | 01M61EKNQKDXJFGBKEXDJVFTTH | done | none | make it possible to integrate stuff on somth else than main (e.g a branch that we have to work on for a while) | b:fxb1 |
| 484 | 01M61KX6S2TH5ATTJJ8DE5FQ7D | todo | none | Use animation skills for plugin UI work | b:7ch9 |
| 485 | 01M61MXV06YFSRPJV9XKQJBTA9 | dropped | none | should be unpinnable though a single click on the pin icon in the tab item | b:ngv0 |
| 486 | 01M61QPP0D7PCJ5C4VY6W24JEQ | todo | none | Idea: thread summary with key moments | b:t36s |
| 487 | 01M61RCNW63VDZDDHJD1ZCDPSV | done | none | Make dragging on the revision graph feel fast | b:py2k |
| 488 | 01M61TCN5VAFE25Z0Z2H8WTSS1 | done | none | Make subscription usage refresh reliable | b:a0an |
| 489 | 01M6441RMA3SF67KQGQPV4A1GB | done | none | ![image.png](t3-context://v1/image/image_f44cbd17-80b1-458a-9f4b-414bf0654e35)  sign in should be on another line (below), so it takes less space | b:xgah |
| 490 | 01M64425BENB4E8JTE799VZWX4 | done | none | ![image.png](t3-context://v1/image/image_97c6dc7b-05a7-4522-8895-05091908594d) image ref lost the blue style (like session refs) | b:9ckk |
| 491 | 01M64M7QT50H7BM50MNJYAWDNE | done | none | just got a PI_AI_ERROR saying claude isnt logged in despite the ai accounts saying its fine ![image.png](t3-context://v1/image/image_e02acfca-cbfd-4630-b93e-8e0d38f2a9a2) ![image.png](t3-context://v1/ | b:dw15 |
| 492 | 01M64M874NHWRMDXZ03H1WJ4EP | dropped | none | update dsh itself ![image.png](t3-context://v1/image/image_51012447-1960-4454-9200-b2d4a629a2d8) | b:32ej |
| 493 | 01M64MAN3Y1X1ZQ2ZA6QK5Z6NK | done | none | let's split the jj panel into 2 distinct panels; and no need for anything above the tab items like thats just useless ![image.png](t3-context://v1/image/image_1e7c3526-4540-4bb0-88b2-616493cc75e7) | b:bm76 |
| 494 | 01M64MH1SNN93C4HZ59N2QMCAA | doing | none | Low-priority follow-ups from the opencode-parity run | b:5xgt |
| 495 | 01M64MNHM8TCNSNHESF1KB43RJ | done | none | just clicked t3code-parity.md in the screen ![image.png](t3-context://v1/image/image_d60db33a-7b15-46df-a3e7-a2ae24485d34) | b:6z30 |
| 496 | 01M64XYGNH86510A7BTMVY8FX0 | done | none | seemingly connected acc fails again; codex | b:4wn4 |
| 497 | 01M650398JNS24B3CBFBDDATFS | todo | none | Compare the editor with modern-monaco and the native DSH file preview | b:25bp |
| 498 | 01M6503GJQ08NGH227VCV3HB3K | done | none | pierre diffs / pierre filetree? | b:xqm0 |
| 499 | 01M664S68GWP1E3SHKEZ1C5500 | todo | none | Compare community OpenCode GUI plugins with dshfiles | b:c7f5 |
| 500 | 01M664XQ1WG42PFN3ZCM5S1C64 | done | none | ![image.png](t3-context://v1/image/image_32cce068-28c5-4d2f-ae0e-bd34b08e4649) "This workspace is no longer present. Refresh the graph." bug revisiongraph | b:kmf6 |
| 501 | 01M664Z1GKQ586FF05JXQ8YCDF | todo | none | Show the call path of a change as a tree in code review | b:t7de |
| 502 | 01M6650RX6NYGGCCREMC5RCZKA | done | none | ![image.png](t3-context://v1/image/image_923e8708-06bc-4758-a3ff-b15901b6fc00) | b:aa7k |
| 503 | 01M6652K8V28JPSEES1MCSG354 | done | none | Show a recovery step when a conflicted main bookmark blocks a thread workspace | b:vjac |
| 504 | 01M665H8N3S6ZVGZFRVJM4JX97 | done | none | skip image in titles + dont use "t3-context" instead it should be "dsh-context" ![image.png](t3-context://v1/image/image_81470c7d-72a8-4357-88ba-bf56fab8e2f9) | b:e8se |
| 505 | 01M6662TZZC3013S5R1932H81B | todo | none | Explore a home page that sums up the work of all agents | b:jc7t |
| 506 | 01M666HRB83Q500V4AMB4YYNEV | done | none | pulls.review "That thread workspace is no longer on disk." -> should go back to a project instead ![image.png](t3-context://v1/image/image_cf520732-18a2-4cae-8225-51b956ff3f1a) | b:w0th |
| 507 | 01M6674EHZQ31VGZBRCX1F8G84 | done | none | when hide immutable is toggled it just looks weird i guess? ![image.png](t3-context://v1/image/image_3bc03a82-935f-42f1-9630-e9a4812c6f71) + there's a double spinner + somehow there's 2 "default" work | b:1ba8 |
| 508 | 01M669GF972YZ24XR9BDWV9G2D | todo | none | Evaluate group commit for session persistence | b:164y |
| 509 | 01M669KDT3E8M3Q30JHVQSB5W1 | done | none | tab title should be truncated if too wide ![image.png](t3-context://v1/image/image_04958c85-1b4a-40ef-9cde-e894bb48be40) | b:99as |
| 510 | 01M66G51MV2KAA9SWCC6NGX0M3 | done | none | Reduce repeated API requests from plugin clients | b:ea0y |
| 511 | 01M66G55XT8ZRT5XWGGKX4DWHZ | todo | none | Idea: continue a full thread by retrieval instead of compaction | b:eqnk |
| 512 | 01M66GDZYEFQAQF9WC7X460VKE | todo | none | Recreate a UI animation from a video or GIF | b:akj9 |
| 513 | 01M66GQ0PYJ0ED2A5C1C43K8VB | done | none | the thread navigation horizontally stacked icons (with "..." button to see all etc) ![image.png](t3-context://v1/image/image_6e70f942-e34f-4a2d-a6d5-25786b9630d5) should appear in the collapsed sideba | b:zs2k |
| 514 | 01M66HAVBX6WW8CCDHFZ6ATJA8 | done | none | switching to another model doesnt seem to work right now ![image.png](t3-context://v1/image/image_dea831c6-a6fc-48c2-b642-3442ef937064) | b:rbdz |
| 515 | 01M66HBNJ96Z6TMCKQPFDR42A7 | done | none | it tried multiple times to resume while the quota was reaching 1min ago = we shouldnt retry straightaway with the same acc/model ![image.png](t3-context://v1/image/image_34f37bea-20a7-4e5f-b1ca-23561c | b:jpn4 |
| 516 | 01M66HJ553WY5NXZPBC91505W4 | done | none | "resume" button style still not ok ![image.png](dsh-context://v1/image/image_182eb227-cd13-42ec-b3b9-94912907f767) | b:zqrv |
| 517 | 01M66J7TNM3B2EZW6WHZ0BEFVW | done | none | hide immutable super slow | b:d1ed |
| 518 | 01M66JHD5KX603VXDFE2MH8FYW | done | none | i just pushed so main should be = main@origin (like we can see in the screen) but for some reason: | b:eg6c |
| 519 | 01M66Q531H67GS41SVHSBFBVH9 | done | none | still getting this message  ![image.png](dsh-context://v1/image/image_0aed39cc-4492-4585-ab69-54889fdc78ba)  "/Users/astahmer/dev is not inside a jj repository." | b:nvcb |
| 520 | 01M66QF23PJFPT97BX1H7D92T8 | done | none | issue ![image.png](dsh-context://v1/image/image_03163f47-8052-4359-9fd5-00170dacf59b) | b:p34a |
| 521 | 01M66VJRSMETRVERB5P19XHRCK | done | none | ![image.png](dsh-context://v1/image/image_f94164b5-a9a2-4b53-9786-531df7208d8b) edit/delete buttons should be shown on hover only & not be in a menu, & the reply shouldnt take that much empty space im | b:mhn7 |
| 522 | 01M6711RJB12P1K8CNFC31VHW0 | done | none | cleanup workspaces missing ones ![image.png](dsh-context://v1/image/image_686369fd-fbdb-401e-9c68-b1621155a8ef) | b:3xzf |
| 523 | 01M67Q07P0BTHFRAQQN1AF2KRV | todo | none | Evaluate agent-desktop to let agents operate desktop apps | b:74f8 |
| 524 | 01M67Q1NNRAM2BY27NP3TPHKRT | todo | none | Add diffmap-style design reviews for agent changes | b:085w |
| 525 | 01M67Q2BAF2D7P1TSR2NQFN3DT | todo | none | najar coworkers dots grok bot https://x.com/fayazara/status/2116241460685308125 | b:hybp |
| 526 | 01M67QN67BRYFADTF225NR94WJ | done | none | now we need to ensure our jj plugins can ALSO work with git. its fine we can keep the jj naming cause we will prefer using jj if available; but we should have a vcs interface or somth & jj should use  | b:tm1k |
| 527 | 01M68SWYZSHDH0RQJ5ZQMCBJQ5 | done | none | annotation https://x.com/stylessh/status/2116284557578367263 | b:radn |
| 528 | 01M68T975CXGGBX1S4RPKRBCPT | todo | none | Compare the annotations plugin with Tencil | b:bdj9 |
| 529 | 01M68TAF2W3R6TY5NNXV48SNBJ | todo | none | Evaluate the unslop skill for plugin UI work | b:4tgk |
| 530 | 01M69BJWYQK8PXX25JCB7B05GS | done | none | Effect migration — settings-shell Host half | b:zv2c |
| 531 | 01M69C1Q5ZCBB7R5YXPA81DDW5 | done | none | Effect migration — git-worktrees Host half | b:bqcx |
| 532 | 01M69R45QE9J9DGQJJCS282DPS | done | none | Effect migration — agent-toolkit Host half | b:x986 |
| 533 | 01M69S9DHXBG8JCVWAVV3M1G2J | done | none | Effect migration — resource-packs Host half | b:n9wa |
| 534 | 01M6A1P55W7APF4Q77DSRX3DGH | done | none | Prevent duplicate workspaces for ambiguous destinations | b:x137 |
| 535 | 01M6K0YY7C5TQ9DVQP2FEE183A | done | none | we need to fix jujutsu revision graph "loading older revisions" which is maybe not eager enough? so we need to keep (or even optimize further) the performance while making the UX smoother than it curr | b:fe08 |
| 536 | 01M6K2V6RY2B6TGE6RS3Y38ATZ | todo | none | self improve & check effect refactor threads to see if we can improve anything | b:z0gm |
| 537 | 01M6KETWTZ9YHWCFDWWB0ZM89Q | done | none | code waterfall animation https://x.com/flohoeller/status/2117957229227786507 | b:cgb7 |
| 538 | 01M6KEVV0JEP6NYT4YED3C5P7J | todo | none | make that as a skill or plugin or w/e https://x.com/googlewaqas/status/2117613798370545971?a=NH6TGF8_3fV7ZV1Q4-w&s=19 | b:qebr |
| 539 | 01M6KEW5BBHNAJ895FG1K3XFST | todo | none | Decide if CI should use a remote build cache | b:x820 |
| 540 | 01M6KEX2QW7M750CPH2PG2E6XX | dropped | none | grok bot like? | b:6wdm |
| 541 | 01M6KEXD9JXKYGSTKYCXBZHF33 | todo | none | Show agent checkpoints as a branching timeline | b:kmds |
| 542 | 01M6KEXXRE05YVE987YW0GNR33 | done | none | Recover a turn that fails on "stream idle timeout after 120000ms" | b:2mfd |
| 543 | 01M6KEZD7403Y334671K28XJC3 | done | none | Recognize workspaces integrated into other bookmarks | b:gkam |
| 544 | 01M6KF02F4EYPWJMJAAST1KAD5 | done | none | multi host fix ![image.png](dsh-context://v1/image/image_9ab2e471-c087-4254-af91-084625fe6a82) | b:hng6 |
| 545 | 01M6KMX6K662JFARR0WCHFC64X | todo | none | Make the strobe benchmarks run on macOS | b:bhb0 |
| 546 | 01M6KMXMK2HPWJ7Y291ZCJ2NW2 | todo | none | Take ideas from a minimalist workflow builder UI | b:cz0d |
| 547 | 01M6KNYGFT7Y3172JCQTY39AT9 | todo | none | Make the activity timeline an inbox for agents | b:h2c1 |
| 548 | 01M6KP25KTH8SXD1N9K7HP6B90 | todo | none | Expose UI actions as agent tools in the browser | b:w7xy |
| 549 | 01M6KR91XAVFM6641WHWSB13V4 | todo | none | Measure the cost of a parent thread that waits on subagents | b:0zsz |
| 550 | 01M6KR9GPB1719ZA0KFD985VAT | done | none | slim down agent-communication after the Codex A/B | b:1ncp |
| 551 | 01M6KR9GQ9Q1NBQJ7131FKR3Q0 | done | none | Keep session-scoped model selection local | b:dev6 |
| 552 | 01M6KR9GS8T72JZZFQEXMYGGQG | done | none | secret CLI reports cli-failed for every reference from the Host | b:853p |
| 553 | 01M6M309R61RFAT0NKN9Z9A7D2 | done | none | Open a combined review for multiple revisions | b:73vy |
| 554 | 01M6M30R5124YJY4PQ7PKEBS9E | done | none | Backlog bulk action bar wraps badly in a narrow panel | b:b012 |
| 555 | 01M6M315M5TF0GSZ2WMTEJD6DS | dropped | none | still getting the "/Users/astahmer/dev is not inside a jj repository." error | b:gv1f |
| 556 | 01M6M32Z3QK5R85XGG3E9T0KA1 | done | none | Opening a presented file from the chat does nothing | b:8pgz |
| 557 | 01M6P0C433VJ4GCME21JYP07FP | todo | none | Use the agent inbox component as a reference for the attention inbox | b:058f |
| 558 | 01M6P0CCYGW1XWZ95HDBBZX5KA | todo | none | Idea: GitHub pull request panel with merge blockers and agent hand-off | b:hp31 |
| 559 | 01M6P0CQYAZ8DAR0SCFWQX4SMA | todo | none | Improve the policy editor with conditions, effects and an impact preview | b:czfk |
| 560 | 01M6P0CYXT0ZMA87TDDZW03861 | todo | none | Show subagents as a tree with status, model, cost and time | b:w1sn |
| 561 | 01M6P0D6JG620GHW2C22CZBTA0 | done | none | run view for your coding agents https://x.com/HeyAnantJ/status/2118017842285261163?a=dV3iQC4g7hoIG4Q14xI&s=19 | b:b568 |
| 562 | 01M6P0DC88NH3SV9RXP9XTYFEV | todo | none | Use model router and empty-state UI references for DSH panels | b:kh4e |
| 563 | 01M6P0DHY2GBTRKQ8GTMPNEHT5 | dropped | none | workflow builder https://x.com/marcelkargul/status/2117735628896981035?a=Y4Y2Ix5eD2JlGjwDCZg&s=19 | b:y8rh |
| 564 | 01M6P0F7Q5M6C40XYMF0V6FKSM | todo | none | Improve the event and trace explorer UI | b:8hwb |
| 565 | 01M6P0G5QJGRZ7M3S690CXSV51 | todo | none | Let agents send documents to an inbox for async review | b:0s24 |
| 566 | 01M6P0GXBW1BH9JRZNEAHRHVYV | todo | none | Use a meeting-notes layout for thread summaries | b:b0tf |
| 567 | 01M6P0K4M4GGKK6GRZKCB9DDZE | todo | none | Compare dshfiles with Rakazo, a self-hosted agent teammate app | b:h50g |
| 568 | 01M6P1KCXA4MSKHZHAVK1YXRB4 | done | none | Keep workspace cleanup failures linked to their owning project | b:62he |
| 569 | 01M6P4GRR126SK4TFCFE2X0X2X | todo | none | Show backlog dependencies on a timeline | b:xpwt |
| 570 | 01M6P4H9FXRTTDVGE832SHXYJ5 | todo | none | Explore an infinite canvas to compare UI prototypes | b:1xbp |
| 571 | 01M6P4K2654E95KT0DSSVS9M0W | todo | none | Idea: budget and spend chart for AI usage | b:ya41 |
| 572 | 01M6P4MDJ9Z35WP3HBCTB5CQNP | todo | none | Estimate the value of a subscription from real usage | b:kved |
| 573 | 01M6P4P5PZ2256C6WDYQ9XBSVY | todo | none | Use dense status charts as a design reference for plugin dashboards | b:m533 |
| 574 | 01M6P4XPFYG1R5EAP1R8HDNX6X | todo | none | Add a cost panel with spend per model and prompt cache savings | b:2hwh |
| 575 | 01M6P54SGZ6RNN2Z466ETPQRN9 | todo | none | Show spending limits as a direct, visual control | b:bcvm |
| 576 | 01M6P5B93ZB9CGD5W8P87G21T6 | todo | none | Add an agent graph view that joins threads and revisions | b:pkha |
| 577 | 01M6P6A1VZPYY56FWAXM1ART47 | todo | none | Show the usage history as a contribution skyline | b:9q85 |
| 578 | 01M6P6BG2X9W8RBP5XFCJ7GRMM | done | none | every agent-generated backlog item should have a default tag so we can easily filter them out; i need my backlog view to remain clean if i need it to | b:8knw |
| 579 | 01M6P6C70C8X5RW9K4CBNTB7XD | done | none | we should be able to link PRs/branches/revisions to the backlog items (when relevant) | b:st24 |
| 580 | 01M6P6F5M2W6FDQFHFXQE59X96 | todo | none | Show an audit log flow with charts in the activity timeline | b:vqvw |
| 581 | 01M6P7652AWKYFFXEKVBS4M8S1 | doing | none | Render a Mermaid flowchart in plan documents as a diagram | b:84ec |
| 582 | 01M6P79G1X9G7B64RNV5EF3199 | done | none | i think we used to have a way to resize the content width to w/e we want it to be | b:nmr2 |
| 583 | 01M6P7Q7X99GJTNNV1RG7DK0EY | done | none | Backlog v2: SQLite op log, short ids, agent items hidden, shipped digest, multi-source sync | b:9yk2 |
| 584 | 01M6P958SK406HNKC36HFG06H0 | todo | none | Add a graph view of agent memory | b:as6w |
| 585 | 01M6PA9KPDZDS1XW44Z9NV4RKM | done | none | Subagent badge in the thread header moves and changes label on hover | b:fmq0 |
| 586 | 01M6PACYEXKEZ2MYTJ27WR5RP5 | todo | none | Add a tab switcher that shows tab previews | b:v5nw |
| 587 | 01M6PBG9DBRHYHAFCJMQHMC6N2 | todo | none | Explore a group chat where several agents talk in one thread | b:em64 |
| 588 | 01M6PFRS9MQK5DG56NMWYBBHTR | done | none | Avoid duplicate edited-file summaries after a turn | b:42zk |
| 589 | 01M6PZ1BFGQ893M3A877RNEYRS | done | none | inbox seems kinda empty & not actionnable; not sure what to do with it | b:fndb |
| 590 | 01M6PZ3F8J7N1QJCNTFSWNQH6H | done | none | Make duplicate-item references clickable in the backlog | b:eg1w |
| 591 | 01M6PZZXBEV889SB1P28VJ2JK7 | done | none | Explore an OpenCode v2 plugin compatibility layer | b:b73g |
| 592 | 01M6Q01SYNK6E05JDHPK2ESWTG | done | none | Explore a shadcn-style registry for DSH plugins | b:82q3 |
| 593 | 01M6Q02N3AE3ABCMNCCJPZDTZ4 | todo | none | remake "dsh web" from scratch (rather than being react based) -> wdyt of using https://docs.kishore.app/kabuki vs using https://foldkit.dev/ (with https://foldkit-plus.pages.dev/) vs using dsh web (cl | b:wzwx |
| 594 | 01M6Q03EMWTT9DZY1WNHAV31EF | done | none | what are the biggest limitations of native dsh? which ones are fixed & which ones are not? | b:p3qy |
| 595 | 01M6Q07NWF2PS34S5Q4S5AE5G2 | todo | none | Review dsh-plugin-dev notes for the dshx docs | b:24fc |
| 596 | 01M6Q08VJCEPSK5RRR3H37BPVE | done | none | strobe benchmark / testing | b:s2cf |
| 597 | 01M6Q0H9GNR3A6FVBAC0DJ2QAE | done | none | Let the only open right panel toggle closed | b:1mge |
| 598 | 01M6Q0SR8W6K1SEEY416AD2XDW | done | none | Audit native DeepSeek Harness capabilities vs our dshfiles implementations | b:pd74 |
| 04s0 | 01M6TVQAQ5E83HHW0WQQT70NRS | inbox | none | retry button styles still suck ![image.png](dsh-context://v1/image/image_097462ba-388a-45eb-b262-de6faade6d2b) | b:wd1t |
| 0b04 | 01M6WYNXBA8E6A4MB6KY49J243 | done | medium | batch writes for the JSON single-layout domain (every put rewrites the whole document) | b:k96h |
| 12s2 | 01M70F0X3KSCWSVFHNHY50YG2H | done | none | Use one style for the backlog, todo and queue rows above the composer | b:q8h4 |
| 13n4 | 01M72FAHWZXFD7DNQFKV39G9HC | inbox | none | ASD-STE100 Simplified Technical English | b:m0nx |
| 140t | 01M6YK4QRNXVCHZYTPB6Z9FYKH | done | none | Automation run history limit returns older or missing results | b:gjfn |
| 17rs | 01M6WCMFK333R6KG3HCKWK7A47 | doing | high | Make the session list cheaper for the sidebar and auto-settle scan | b:zn95 |
| 19ff | 01M72FAA990HH6TCWKHZXV2JGV | inbox | none | mission control https://x.com/flohoeller/status/2120072353459716239?a=NlYoGAhoDnlhqsIwdlQ&s=19 | b:8a4k |
| 1khg | 01M6TZK9JE1CKKFFGE95V3JD09 | done | none | builtin-long-turn alert fires for completed long turns | b:svnt |
| 22t4 | 01M6VX880XQE0CBY7JP6M2NC1M | done | low | send_message on a thread started by thread_create refuses with "belongs to another parent session" and names no alternative | b:ejkd |
| 29vz | 01M72G078Z95XMY9C82YKJB18Y | inbox | none | run view https://x.com/HeyAnantJ/status/2118017842285261163?a=dV3iQC4g7hoIG4Q14xI&s=19 | b:mgb1 |
| 2kc2 | 01M6ZVCSNR49H9XEMEXAHHK38Z | done | none | a stopped thread floods Needs you with one blocked flag per item it touched | b:kws5 |
| 2kq2 | 01M75RYQ3Z97SDR29HYJDA7EP4 | done | none | image not showing ![image.png](dsh-context://v1/image/image_bd6dc102-d345-4a6f-b18b-7a1e26d710a8) | b:6qbw |
| 2ksz | 01M6YM78D6GXTWJSNBR33D4PQ7 | dropped | none | Review marks batch leaves live state stale after partial write failure | b:zjyy |
| 2ng6 | 01M6VYYNKPNNFPDF4NZ8HBK9KS | done | medium | Fix compaction thrash and skill loss in long threads | b:zgd8 |
| 2vec | 01M6WKG3B4F907M5ENS3T387TP | todo | low | Resolve annotation CSS-module classes through sourcesContent | b:0mdw |
| 2vw5 | 01M6YSGKKJ63FEVC5Y3F6FYG3R | todo | none | Update the pinned DSH core version to the latest release | b:33s3 |
| 3ana | 01M72FXC9GBKXPX4DW0YCWXXSZ | inbox | none | temporary chat? | b:9yvz |
| 3sx6 | 01M6YSG9CMD10S5PAG9THHQSSK | inbox | none | Evaluate the xstate v6 beta for plugin state machines | b:yt9g |
| 4ea6 | 01M70BWHD5XRZ5QK50Z2ZSSNVQ | done | none | chat/session markdown lists lose their numbers and bullets | b:sm62 |
| 5k85 | 01M75GA419B17FYH9P3GQH4ZSR | done | none | this summary is nice but we should have a link to our version / to latest on the version number directly + have the release timestamp (pretty) for both so its easier to know how late we are | b:kvay |
| 62st | 01M6WWANZV16CNBQ84V8ATDZW2 | dropped | high | compact in bounded-concurrency chunks instead of 3-9 sequential provider calls | b:6gw0 |
| 6wbh | 01M6WK1PJDM1TRM73A5QM9E7JQ | done | medium | annotations classCandidates regex swallows the separator, so two-class selectors never enrich | b:b3xx |
| 7gtw | 01M76AP2HNYJ2MSFQ5ER0VJGEY | done | none | AI Accounts: model list and quota history fail with "Expected no excess property" after schema drift | b:hewj |
| 808w | 01M6YTQZRPBEQFPGBXKDDDD61A | done | none | request/header repeats the 455-tool catalog every request series | b:crvq |
| 80tr | 01M72F8RV4PHCG1577EDFQEP1J | inbox | none | gh plugin https://diff-kit.com/ | b:jrda |
| 8cfv | 01M6X30JTDGAPEZ3TZRGQ0KYJE | done | high | jj-cli view-read cache retains unreachable entries (up to ~570 MB worst case) | b:nhpy |
| 8k7k | 01M6VDRASKTP4A534S7BQ701XR | done | high | implement the project onboarding plan (P1-P6) | b:hey5 |
| 8zcm | 01M6VZV0VS0M3BQKB13C6J9W0G | done | none | Give image-only backlog items a short title from a vision model | b:xkdb |
| 9vr8 | 01M751VFEKECK63P3JX7SWG884 | done | none | clicking a link that opens a sidepanel browser leads to an empty panel ![image.png](dsh-context://v1/image/image_ba237f0b-7dd5-4ef9-9cf5-53942095ea04) | b:p5j2 |
| 9ya4 | 01M6X2R6NB7W9JVNEVMJPZF5E3 | done | low | replace request-messages' per-request snapshotEvents() copy with an incremental step/start fold | b:djnp |
| a2af | 01M6X59RKWGV1NHRXZEMJ065MV | todo | low | Decide whether to cache resolved secrets to avoid slow keychain reads | b:7bgb |
| am11 | 01M75GMG83XV036GHCA2QAW103 | done | none | we need a submenu for "copy > xxx" options ![image.png](dsh-context://v1/image/image_b2c4e417-8190-42fd-99d1-5c93931b32d4) rather than all in the root menu for the backlog items | b:2kmd |
| arv6 | 01M72FB0WJEP5WYVAT477AWRVQ | inbox | none | compare our html tool with https://x.com/libukai/status/2119277255000207415?a=xRLzDTU5jPYnVMBa6mM&s=19 | b:14cz |
| bha9 | 01M72HPW2HVMX85JJD3XAB55J3 | done | none | look into our component gallery and see if anything could be used for actual features | b:581s |
| bvsv | 01M6XFXGK13TD8TR47ACEN2FWS | done | none | checkout sync reports "restart needed" forever for library-only plugin packages (jev, sqlite-store) | b:8jaw |
| c25e | 01M6VHMWBQ4SKAWWT9XNKYMHH7 | done | none | feat(references): render every reference kind as its one chip and restore chips after a queued edit | b:js59 |
| ccdj | 01M72FX4A1REEYJRXTM7YC557P | dropped | none | audit log screen https://x.com/FaizalSukaimi/status/2118723832877863293?a=xwOsbZUjGJ5xCWXuCtc&s=19 | b:nmq9 |
| cs4h | 01M72FVCEF0E8Y021JD7R57BZA | inbox | none | mission timeline https://x.com/flohoeller/status/2119117345528623293?a=KAlNT9RCn1KmK5aU0Uw&s=19 | b:7spy |
| d060 | 01M6X358ZT567R0MM98HNAXDYH | todo | medium | Share one Effect copy across client plugin bundles | b:amm3 |
| d3b3 | 01M6YKKAXBN3F83A520ZYR52GE | todo | none | Let users and agents close an obsolete user question | b:ssgf |
| d5zd | 01M6YQSDYMFE9V8WWG7Q2V7VA2 | doing | none | Bound browser memory for opened threads | b:xbag |
| d6wb | 01M70BCPH3N5DJMCSRR7VKYANW | done | none | Empty drafts come back after a restart (cold list cannot prove zero-turn sessions are blank) | b:60j0 |
| db2p | 01M6YK9A17P4AGZADF6873J8YW | doing | high | Find what holds 4–5 GB in a long-lived browser tab | b:4em7 |
| dbd1 | 01M6WW449KHV7WT8GRK6NF0N0Z | done | urgent | context compaction fails closed on real sessions (prefix-too-large), 60-70% of attempts | b:nxma |
| ddzd | 01M6X1K6A7GZK0NCP54PFD0E10 | done | low | Remove the O(n²) array copy when the test-run card groups tests | b:mm7s |
| dx1k | 01M6Y969BM3G0GZ5WT2P079JDE | done | none | lazy Host halves for panel plugins (dshx primitive, ~80 MB heap) | b:dk8f |
| dzjy | 01M6XFM8NV8DV4RCV1RHF1A18Q | done | none | Make rows in the workspace cleanup dialog more compact | b:y63g |
| eh2z | 01M72FA1Q9JJCVXFZGB43XTZQV | inbox | none | backlog refacto UI like this (drawer instead of pushing content for opened item + 2nd sidebar) | b:8f88 |
| eqtb | 01M6VXH1WRSCZVBW1H7GSQV5XT | done | none | opt-in thread subscription (a thread should not wake its creator by default) | b:hg0f |
| fpwv | 01M6YJ7TA55XCJBNAFGS2S7467 | done | medium | Let dshx load a panel Host bundle on first use through a facade row | b:sk02 |
| ftr2 | 01M6R5B92KBZ5WXS2PRBBQ6G70 | dropped | none | improve activity timeline showing which agents did what (only relevant stuff, no noise, kinda like an inbox) | b:2qtx |
| g30q | 01M6R5702BK6YPXJJQRKE9A6C2 | todo | none | Let people and agents join the same thread | b:v9h8 |
| g38f | 01M6R4BQV7TAZAXYXFZGAYM1Y0 | todo | none | Add dot-based chart components to plugin-ui | b:kv0k |
| g689 | 01M769F0W7546ME42X1RJN2XCZ | done | none | horrible looking stack trace thing ![image.png](dsh-context://v1/image/image_c9cb574b-9095-42ea-b61f-a72d68ee064c) | b:ptq1 |
| gcv2 | 01M6YRQEA6TTPNR6FK4RTRH11P | todo | none | Keep image attachments when a reload interrupts a queued-message edit | b:3wd3 |
| gtg8 | 01M6TV8468ERYX61H2HA7VZP9T | done | none | couldnt create a gh issue after clicking "create" (a toast was shown after a few seconds) | b:f7t2 |
| kg0q | 01M6WCDVGCZSDMDNP1DMA3JK7B | done | medium | Fix the AI accounts quota sweep that times out at 30 seconds | b:1vsk |
| kh4b | 01M6TV3ASR7AQT9FBE5ST20D1X | done | none | Make items in the "Other" inbox view actionable | b:bsn7 |
| kk6n | 01M7783BJWG7HQQHKDNME0JJEN | done | none | Scratch E2E client reconnects while Host stays alive | b:s4na |
| ky24 | 01M6WAEBDPYVYJE1K9GB5J1REV | inbox | none | Show all pending agent decisions in one "Needs you" overview | b:qcmq |
| m1nf | 01M6TVG3MPCYPCCBRVE3F3TKAE | inbox | none | there's too much noise the UX becomes overwhelming ![image.png](dsh-context://v1/image/image_95d44361-11c4-4383-80ee-fb7e215b35fd) | b:343a |
| m68f | 01M6TVRQTZFDMP74JHVJKBJQQK | dropped | none | is there anything to fix here? | b:5w2h |
| nahh | 01M6V2NS1MJVWJ3HZMQZ1DKR1Y | done | high | Queued message edit left image references as literal [Image N] text | b:bm41 |
| nz7w | 01M750JGXQ1KXR861PJYVSX4BE | dropped | none | scheduled runs https://x.com/componest/status/2120414027017056707 | b:w28d |
| p401 | 01M76AP1KGDXD95BW4NTM47RSB | done | none | Add tab fixed width style and tab QOL | b:srq6 |
| pa5a | 01M72G00B8HW7VR1N03PV66RSA | dropped | none | agent tree component https://x.com/componest/status/2118225372915351928?a=8PFyTevfyMII89c1048&s=19 | b:qbyw |
| paz1 | 01M6TVCWNTSX7P3RGNHB997VSP | done | none | Open backlog settings without replacing the backlog view | b:yexw |
| pgn7 | 01M6WBN4VYEW64R2VG77CY0ESK | doing | none | Show the subagent name and a short task title in subagent rows | b:1d8h |
| qrmm | 01M754S7GMXG4GK63AWNKH3NM9 | doing | none | guided tour of dshfiles / onboarding with interactive setup (see bb, t3code, opencode etc) | b:5r9f |
| qy4w | 01M709F7HJ4T6BPSS4DHMMJBJM | done | none | durable issue: i sent a reply mentioning an agent and then (another, from a completely unrelated thread) agent restarted dsh but when the dsh app restarted the thread (which should have been created)  | b:mx6a |
| r5rp | 01M6WSG5D8GYRB05T19J85N388 | done | medium | dshx pluginStorage.list pages the whole key table per read | b:ajw3 |
| rfp1 | 01M6YQSDVBQ84ABCCMV8XYAABN | doing | none | Reduce the Host heap that session replay data keeps | b:51d7 |
| rmkm | 01M73WW9NDQ6ZGSQDDR40VMG17 | done | medium | subagent model routes are frozen at Session start, so settings changes never reach a running thread | b:cmbn |
| rtf5 | 01M6WDD3DJKB69TZVQ1QXJEH5F | done | medium | jj_edit_times fails the whole batch when a commit has no jj operation | b:rq41 |
| rvxw | 01M6WZBD6V1BART450EA6N4EDW | todo | low | Write the thread-share view counter in the background | b:dmxj |
| s18m | 01M75GH09XNRKVBHGPG3EGT673 | done | none | i should be able to drag & drop the "b:xxx" directly into the thread chat composer to mention it ![image.png](dsh-context://v1/image/image_bfef3f3a-2360-4708-9813-247b9f279538) | b:506s |
| srap | 01M6WGDT2CW6A5AECSV89WDYDG | done | low | Stop the secret catalog table re-rendering all rows on each keystroke | b:rxa7 |
| szvp | 01M76G8NB4BWDQD1EB1R06N8G4 | done | none | open in backlog doesnt actually open the backlog details page ![image.png](dsh-context://v1/image/image_e697c021-37df-4b97-9124-6f1fec25ff52) | b:21tk |
| tawg | 01M6R7233XRYAA18S5E0JJ1Y2E | done | none | footer ai accounts prevents the "restart (pending x plugins)" from being shown ![image.png](dsh-context://v1/image/image_0555b404-9f55-48b5-87f4-75d8418307d5) | b:zmmf |
| tbav | 01M6TWVYJ91YX2TV5BPG32V3YF | done | none | Windows: DSH crashes at startup because dshx bridges listen on socket files | b:9ts2 |
| ts84 | 01M72FW1E4W5MKFYNQ7HHPDJM8 | inbox | none | json-render/chat https://x.com/ctatedev/status/2118853661040295997?a=IDIsywYsv0psgXQDgeM&s=19 | b:d1j1 |
| tzqc | 01M72FWEQZQJEE4NPKGWWYT2PW | inbox | none | agent diff chart https://x.com/zzzzshawn/status/2118908341795905841?a=spAdUj5Gw9c5S3ABVtY&s=19 | b:vpdn |
| v0zh | 01M73A24186NVFD8HVWD1N25FB | done | high | jj_thread_isolate gives subagents their parent's thread workspace | b:cwwd |
| v9ex | 01M754W3RQT6HNX0M2ENHZP4V8 | done | none | Expose plugin capabilities outside the browser: dshx CLI, MCP or a Host MCP endpoint | b:wm9c |
| wc8d | 01M6XYSGPX3S7FH9D9B42WWB05 | done | none | Let the user collapse the list of subagent rows in a turn | b:q99t |
| x8g4 | 01M7094ZMWYFHZHJ54RD3W36FG | done | none | tupu improvements | b:1g26 |
| xf9w | 01M6VXQ4CXXYPFA8AA4VQ76DEH | done | medium | Archiving a thread fails after 2000 archived threads | b:f7ph |
| xm29 | 01M6Y9T3QSJYW0RBN4GSAMQY88 | done | none | perf(client): cap resident per-session state in the browser tab | b:zzny |
| y3h4 | 01M6XHQ0WHAG577EHN6PB0MPDZ | done | medium | ai-accounts quoteRoutes fails with LegacyHandlerFailed on every thread switch | b:11gx |
| yhpf | 01M88XMCHX8N0T8J67K8R58S10 | doing | medium | Phone UI/UX: land the shipped stack, then settle the remaining decisions | b:s0vj |
| z0sm | 01M6WWZJD2TN7XN15EWYQQHMPV | dropped | low | the `@` mention source issues 4 Host calls per keystroke, 2 of them query-independent | b:zdb5 |
| zhck | 01M70AK7VB9FTDR5W0SGENK2J4 | done | none | backlog thread opening message cuts the item preview mid-word | b:zpj8 |
