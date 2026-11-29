# dshfiles performance wins: research and transfer candidates

Status: **CANDIDATE**, 2026-11-29. This document reports research and does not itself implement changes. Both bench scripts in it were run once on the host in [Reproduction](#reproduction-two-benches-on-this-host-2026-11-29); **no maocode win is established** by those numbers, and every claim not marked reproduced there is unverified hearsay from another agent's report. The prior research this plan was written against is a machine-local file (`maocode-threads/thread-410c9f/.tmp/plans/dshfiles-perf.md`, not in any repository), so it cannot be read from a checkout and its historical numbers are not repeated here. Its web claim that every transcript item is mounted is stale: [thread-view](../../apps/web/src/web/views/thread-view.ts#L1012-L1036) now calls `windowItems` before rendering.

## Method and scope

Read-only `git log --oneline --grep=perf -40` in `/Users/astahmer/dev/dshfiles`: matches commit messages including bodies, reachable from current HEAD, not all refs. All 40 messages and change statistics were inspected; selected diffs for `b112e1b0290` and `86461b2ac68` were also inspected. Most diffs and proposed maocode analogies remain unverified. Cross-repository IDs below are dshfiles Git commits. No source was copied. The dshfiles benchmark figures quoted in the two tables below were reported by another agent and were not reproduced here; only the two maocode benches in [Reproduction](#reproduction-two-benches-on-this-host-2026-11-29) were run.

## Correction: requested forty-commit selection

The exact `git log --oneline --grep=perf -40` on current dshfiles HEAD returns the following, including documentation, tests and commit-body matches. The assessments are provisional: most individual diffs and corresponding maocode seams have not been verified.

```text
54735dcec99 docs(perf): record the second live drawer probe and its P2 read
ef8623ca9c4 test(perf): re-read virtualized list rows for each phone switch
eef66269b1a perf(chat): skip layout and paint for off-screen phone transcript rows
5a22991b3b9 docs(perf): record the live drawer-mode phone probe
4efb66c7b84 perf(rich-composer): render the context detail slot only while the meter is open
189e8ffe385 test(perf): measure thread switches in drawer mode too
0dbf70ea602 docs(performance): record the settings writes behind every phone open and Back
e0277d8fa8d perf(settings-subagent): read the model catalog only while the card is shown
e0f4057c28f docs(performance): record duplicate switch reads and the auto-archive retry
2401c830975 perf(multi-host): share one thread owner read across the bundles of a switch
130e9579bba perf(plugin-ui): move working indicators with transforms only
defba065bad perf(ui-styles): draw backdrop scenes on a canvas in a worker
8722f9bd747 perf(ui-styles): step backdrop scenes inline, and only in the focused tab
98f0802768e perf(ui-styles): veil text over backdrops without per-frame filters
6820b52f263 perf(subprocess-local): run systemctl in pooled helper processes, not the Host
8a90604870a docs(performance): record the phone list-to-thread measurements and probe
9af8bd6e3fc docs(performance): record idle polls replaced by Host change events
8edad545af2 perf(multi-host): read hosts and remote threads on a Host change event
57fabf9bd37 perf(session-undo): read undo history on a Host change event
3353f657997 perf(queue-reorder): read scheduled sends on a Host change event
1aea28abc61 perf(traces): read the alert feed on a Host change event
32cc0d9e905 perf(thread-sidebar): read quota recoveries on a Host change event
5a1d1f1b617 perf(multi-host): share one remote interaction feed per page
67ea8e3fe8d perf(thread-sidebar): stop re-adding palette actions on every thread switch
1d7c945d9ce docs(perf): keep the registry churn, long-tab heap and seed probes
ea062b6bf3f docs(performance): record per-thread polls in background main tabs
b5176639dba perf(multi-host): ask a live interaction stream once a minute
d881b4c5993 perf(chat): check an offered resume only while its thread shows
84b6c43b4ed perf(preview): poll dev servers only for the thread on screen
eb0f613f6f4 perf(queue-reorder): poll scheduled sends only for the thread on screen
8be0b5155d8 perf(session-undo): poll undo history only for the thread on screen
ae69574993a docs(performance): record the long-lived tab heap retainers and fixes
8f056ca5425 perf(jj-integration): spread folder location expiry over 15 minutes
50a3ced02ec perf(jj-integration): re-read only moved thread workspaces in a scan
aac3dc7fc80 perf(jj-integration): read inbox thread titles from the activity cache
86461b2ac68 perf(jj-cli): keep a diff over full commit ids across operations
b112e1b0290 perf(thread-sidebar): resolve one thread mention without listing the corpus
0f5e30bfa80 perf(inbox): share attention reads across views
2cab79b7517 docs(context-compaction): compare compaction engine setups on replayed threads
1ee86bb6afa docs(performance): record the drag preview before and after
```

## Review of requested commits 1–20

Evidence level: dshfiles commit messages and file statistics, not full diffs. Maocode references below identify a possible analogous owner, not proof of equivalent implementation or cost. Deferred means reopen on the named evidence; no optimization was applied in this report. Every potential transfer must preserve the shared operation, authorization and lifecycle, and pass measured before/after plus correctness tests.

| Commit | Source change; maocode seam | Verdict and decision test |
|---|---|---|
| 54735dcec99 | Drawer probe: two noisy samples; first-message work remains. [thread-view](../../apps/web/src/web/views/thread-view.ts#L1013) windows rows. | Deferred: profile real phone first-message and long tasks; do not equate products. |
| ef8623ca9c4 | Probe re-reads mounted rows after virtualization. Same windowed thread view; analogous phone navigation probe not inspected. | Deferred: adopt probe technique only if maocode test encounters virtualized stale rows; assert correct selected thread. |
| eef66269b1a | Phone `content-visibility` with intrinsic size. Maocode already uses `windowItems` in thread-view. | Deferred: compare accessibility, scroll anchoring and mobile layout measurements before adding CSS. |
| 5a22991b3b9 | Single drawer probe measured first-message latency under throttling. Thread-view owns the analogous render. | Deferred: repeat representative maocode phone trace, not source timings. |
| 4efb66c7b84 | Composer detail slot is rendered only when open. [thread-context](../../apps/web/src/web/views/thread-context.ts) owns meter and sheet. | Deferred: inspect mount/read lifecycle and measure closed cost; preserve fresh data when opened. |
| 189e8ffe385 | Probe opens drawer or uses Back. Maocode thread-view is a potential target. | Deferred: port only if a real phone navigation probe needs both modes; verify actual controls. |
| 0dbf70ea602 | Documents settings writes causing catalog reads. [main](../../apps/web/src/web/main.ts#L870) explicitly rereads catalog on open. | Deferred: trace writes and reads first; preserve reload freshness and plugin changes. |
| e0277d8fa8d | Settings card watches catalog only while displayed, catches up on showing. [main](../../apps/web/src/web/main.ts#L870) refreshes on open. | Deferred: establish equivalent hidden subscriber and cost; test remount freshness and unsubscribe. |
| e0f4057c28f | Probe expands batched calls and records duplicate reads and archive retry. [threads.watch contract](../../plugins/threads/src/contracts.ts#L216) is one thread-list seam. | Deferred: count actual maocode per-operation calls and retries; no duplication assumed. |
| 2401c830975 | Page-wide per-thread owner resource with 30 s staleness shares reads. [federation sharing](../../plugins/federation/src/sharing.ts) governs remote access. | Deferred: demonstrate duplicate authorized reads; test stale ownership, principal isolation and invalidation. |
| 130e9579bba | Transform-only spinner/shimmer cuts repaint in source benchmark. Thread-view owns analogous rendering. | Deferred: identify and profile actual maocode indicator first; check reduced motion and visual parity. |
| defba065bad | Worker OffscreenCanvas replaces animated SVG scene renderer. No equivalent scene identified. | Rejected as direct port: complex renderer without established workload; revisit only with a measured matching scene. |
| 8722f9bd747 | Focused-tab stepped SVG reduces background animation work; superseded by worker approach. No equivalent scene identified. | Deferred: first find and measure animated backdrop; verify focus, visibility and reduced motion. |
| 98f0802768e | Static blurred scene replaces per-frame backdrop filter. No equivalent scene identified. | Deferred: find actual costly moving backdrop filter and verify readability before changes. |
| 6820b52f263 | Bounded helper process pool avoids forking heavy Host for systemctl; preserves signal order and timeout. Maocode process boundary not yet inspected. | Deferred: Linux traces must establish same fork cost; test ordering, cleanup and portability before pool. |
| 8a90604870a | Adds phone list/thread/Back measurement and records rejected keep-mounted approach. Thread-view is analogous UI. | Deferred: run independent phone probe and test lifecycle before proposing retained views. |
| 9af8bd6e3fc | Records six Host-event poll replacements and census. [threads.watch](../../plugins/threads/src/contracts.ts#L216) already defines a stream, not proof all other domains do. | Deferred: inventory actual idle polling; test disconnect, replay and fallback by domain. |
| 8edad545af2 | Host inventory change events plus five-minute external-write fallback. [federation sharing](../../plugins/federation/src/sharing.ts) is an access seam, not established inventory implementation. | Deferred: inspect host inventory and external edits, then measure; prove reconnect and permissions. |
| 57fabf9bd37 | Undo history events replace active 15 s polling; fallback when disconnected. [checkpoints contract](../../plugins/checkpoints/src/contracts.ts) is the closest identified undo-related seam. | Deferred: verify actual checkpoint client polling and change feed; test writes, reconnect and isolation. |
| 3353f657997 | Scheduled-send store changes invalidate the dock; fallback on disconnected stream. No analogous scheduled-send owner established. | Deferred: identify feature and actual poll first; test write visibility, reconnect and cancellation. |

## Review of requested commits 21–40

Commit-message/stat evidence only; candidate seams are not proof of identical behavior. Every deferred item requires measured need and correctness before implementation.

| Commit | Source change; maocode seam | Verdict and decision test |
|---|---|---|
| 1aea28abc61 | Alert event invalidation replaces polling; [process attention](../../plugins/processes/src/attention.ts#L182) polls a different source. | Deferred: identify analogous feed and test reconnect and missed alerts. |
| 32cc0d9e905 | Quota change events retain clock polling when waiting; [ai-accounts](../../plugins/ai-accounts/src/plugin.ts) owns accounts. | Deferred: identify recovery lifecycle; test clock transitions. |
| 5a1d1f1b617 | Shared interaction feed; [agent events](../../plugins/agent-loop/src/contracts.ts#L210) is related stream. | Deferred: measure duplication; test permissions and lifecycle. |
| 67ea8e3fe8d | Stable registry prevents palette churn; [main](../../apps/web/src/web/main.ts) owns shell. | Deferred: measure notifications and preserve updates. |
| 1d7c945d9ce | Scratch heap and registry probes parameterized; thread-view is possible target. | Deferred: use existing verification first; protect live data. |
| ea062b6bf3f | Background poll census; [process attention](../../plugins/processes/src/plugin.ts#L80) is distinct actual poll. | Deferred: census readers; preserve background notices. |
| b5176639dba | Slower live-feed safety polling; [agent events](../../plugins/agent-loop/src/contracts.ts#L210) is related. | Deferred: establish poll and freshness budget; test reconnect. |
| d881b4c5993 | Resume availability only polled while visible; [agent loop](../../plugins/agent-loop/src/contracts.ts) owns turns. | Deferred: identify actual reader; test side panels and visibility. |
| 84b6c43b4ed | Dev-server chip polls visible thread; [processes UI](../../plugins/processes/src/ui/processes.ts) is related view. | Deferred: inspect actual polling; preserve reopening freshness. |
| eb0f613f6f4 | Visible scheduled-send dock polling, later superseded by events. No corresponding dock identified. | Deferred: identify feature; prove delivery independent of view. |
| 8be0b5155d8 | Visible undo history polling; [checkpoints](../../plugins/checkpoints/src/contracts.ts) is related. | Deferred: establish actual polling; test multi-panel freshness. |
| ae69574993a | Documents session cache heap retention. Thread-view owns UI lifecycle. | Deferred: inspect actual heap retainers and verify disposal. |
| 8f056ca5425 | Jitter folder TTL to spread `jj root` spawns; [workspace project](../../plugins/workspace-jj/src/project.ts) handles projects. | Deferred: trace spawns; test stale paths and bounds. |
| 50a3ced02ec | Cache workspace scans by immutable commit IDs; [workspaces.list](../../plugins/workspace-jj/src/workspaces.ts#L556) instead reads store. | Deferred: establish same scan workload; prove equivalence and invalidation. |
| aac3dc7fc80 | Use activity-cache titles for inbox, accepting rename lag; [inbox](../../plugins/inbox/src/plugin.ts) owns attention. | Deferred: measure title reads and agree freshness budget. |
| 86461b2ac68 | Separate bounded diff cache for full immutable IDs; [workspace-jj](../../plugins/workspace-jj/src/workspaces.ts) owns workspace operations. | Deferred: prove repeated diff workload, key safety and mutable fallback. |
| b112e1b0290 | Direct known-thread mention read; [mentions](../../plugins/agent-loop/src/mentions.ts#L50) reads target thread page. | Deferred: inspect composer path; test permissions and remote fallback. |
| 0f5e30bfa80 | Shared event-invalidated attention resource; [inbox](../../plugins/inbox/src/plugin.ts) owns attention. | Deferred: prove duplicated reads; test isolation and reconnect. |
| 2cab79b7517 | Replayed compaction engine comparison; [agent context](../../plugins/agent-loop/src/context.ts) assembles context. | Deferred: replay representative image/text inputs and measure tokens on maocode. |
| 1ee86bb6afa | Drag-preview measurements under load; thread-view is UI context, not established drag owner. | Deferred: locate actual owner and measure before changing. |

## Ranked candidates and seams

1. **Streaming projection and scoped updates — CANDIDATE.** dshfiles `1f63281d9b3` reports 2,026→4 whole-panel renders and ~70→17 React commits/s; `1d1c09acc8f` reports 60→31 publications for 3,000 rows / 60 activity frames, with structural changes immediate. These are historical workload results, not maocode measurements. Profile [web timeline](../../apps/web/src/web/views/thread-view.ts#L1012-L1036), [TUI timeline](../../apps/tui/src/app/timeline.ts#L343-L358) and thread watch operation in [threads plugin](../../plugins/threads/src/plugin.ts). Adapt locally scoped transient state and stable projections, not a second authoritative session store. Prove append/replacement/rollback, permissions, reconnect, structural immediacy, cancellation and independent view state; benchmark 1k/10k messages and streaming before/after.
2. **TUI viewport computation — DEFERRED.** `timelineItems` builds every item before [view](../../apps/tui/src/app/view.ts#L93) selects the visible geometry. `node bench/perf-hunt/tui-timeline.ts` was run on this host at 1 000 and 10 000 synthetic messages ([Reproduction](#reproduction-two-benches-on-this-host-2026-11-29)): 0.42 ms median / 1.9 ms p95 and 7.3 / 16.7 ms. The 0.133 / 0.378 and 2.243 / 7.607 ms figures previously quoted for an Apple M4 were not reproduced. Neither set justifies a fix. Reopen only with representative evidence of a user-visible bottleneck. Benchmark wrapping, allocation, key latency and resize with representative long histories. Cache or compute incrementally only if measured; invalidate width, theme, selection, fold and edit/rollback, preserve anchors and keyboard navigation. Web already windows visible items; test browser-find and screen-reader behavior before changing its policy.
3. **Keyed reads and shared catalogs — CANDIDATE.** `b7fa1288ea6` describes replacing ~2,900-log corpus reads with one session read, preserving validation/projections and errors. Trace actual maocode operation callers before assuming a similar scan. Reuse existing operation and generation/connection scope, bound caches, invalidate on plugin generation and permissions; prove local/remote fallback, errors, fresh catalogs, channel parity and no data leak. No privileged UI-only API.
4. **Built CLI and web graphs — CANDIDATE.** `033d12b5932` reports editor entry 5.85→0.28 MB via actual lazy chunks, with shared-module/CSS/assets kept inline to preserve identity. Inspect [CLI build](../../apps/cli/build.ts), manifest loader and web network/build artifacts first; existing splitting is not evidence that all heavy transitive dependencies are deferred. Prior research flags eager CLI tree and manifest handling; verify present source and dynamic extension precedence before changing. Measure distributed bundle cold/warm help, version, completion, handwritten and generated commands, plus p50/p95 and RSS; web initial bytes, parse and first interactive. Preserve fresh/stale help, plugin discovery and third-party runtime identity.
5. **Batch and layout — CANDIDATE.** Batch registrations or derived-list work at their existing owner, and use observer/layout scheduling only when traces show repeated work or forced layout. Prove ordering, scroll anchoring, focus and cancellation. Do not add timers that silently delay structural or security updates.

## Reproduction: two benches on this host (2026-11-29)

Hardware and build, for every number in this section: AMD Ryzen 7 3800X (8 cores, 16 threads), 25 GiB RAM, Linux 6.18.58.1-microsoft-standard-WSL2 (a WSL2 guest, so file-system calls cross the virtualisation boundary and cost more than on bare metal), Node 24.22.3, `main@origin` at `6e13742d`, one worktree, no other process of mine running.

```sh
node bench/perf-hunt/tui-timeline.ts 1000
node bench/perf-hunt/tui-timeline.ts 10000
node plugins/processes/bench/follow.ts 1 3
node plugins/processes/bench/follow.ts 5 3
node plugins/processes/bench/follow.ts 10 3
node plugins/processes/bench/follow.ts 20 3
```

**`bench/perf-hunt/tui-timeline.ts <messages>`** builds the whole thread timeline from synthetic messages (every part a five-sentence text block), warms up 20 times, then times 100 builds and reports the median and p95.

| Messages | Median, three runs (ms) | p95, three runs (ms) |
| -------- | ----------------------- | -------------------- |
| 1 000    | 0.442, 0.420, 0.387     | 0.777, 1.167, 1.903  |
| 10 000   | 7.62, 7.34, 6.66        | 16.66, 12.82, 14.72  |

One earlier 1 000-message run, the first process of the session, printed 0.412 / 1.060: warm-up outside the timed loop keeps startup out of these figures. The cost is linear in messages at about 0.7 µs per message. A build is what the TUI does per draw for the whole transcript — `timelineItems` at [timeline.ts:400](../../apps/tui/src/app/timeline.ts#L400) maps every message before `TranscriptViewport.visible` at [view.ts:93](../../apps/tui/src/app/view.ts#L93) picks the rows on screen — so 10 000 messages cost about 7 ms of every keystroke and resize, on this host, for the synthetic text size above. That is not yet a demonstrated user-visible bottleneck: it is under one 16.7 ms frame at 10 000 messages and it says nothing about wrapping, allocation or the terminal write that follows it.

**`plugins/processes/bench/follow.ts <followers> <seconds>`** starts one idle Node child (`setInterval(() => {}, 1000)`, so it writes no output at all), opens `followers` concurrent `processes.follow` streams with `tail: 5` from one kernel in this process, and reports the parent's own `process.cpuUsage()` over the window.

| Followers | User (ms)                       | System (ms)                     | Total CPU (ms)                  | Wall (ms)     |
| --------- | ------------------------------- | ------------------------------- | ------------------------------- | ------------- |
| 1         | 166                             | 69                              | 235                             | 3 004         |
| 5         | 441                             | 249                             | 690                             | 3 006         |
| 10        | 841, 756, 769, 688, 693, 685    | 391, 389, 364, 404, 321, 357    | 1 233, 1 145, 1 133, 1 092, 1 014, 1 041 | 3 007–3 017   |
| 20        | 1 307                           | 918                             | 2 225                           | 3 010         |

All runs timed out as intended (`completed` equals `followers`: the streams stay open, the idle child never reaches a terminal status). The cost is linear in followers: the 1 → 20 fit is about 105 ms of CPU per follower per 3 s, and with the default `followPollMs` of 100 ms ([plugin.ts:78](../../plugins/processes/src/plugin.ts#L78)) that is about 3.5 ms per poll and about 3.5 % of one core per *idle* follower. Each poll runs one supervisor round trip (`get`, [processes.ts:64](../../plugins/processes/src/processes.ts#L64)) plus one tail read of the log file ([processes.ts:105](../../plugins/processes/src/processes.ts#L105)); which of the two owns the 3.5 ms is not measured here, and the parent's `cpuUsage()` excludes the supervisor child entirely, so this under-counts the real cost.

**Verdict: no win, and nothing to fix yet.** Neither bench compares a before and an after, because this document implemented nothing. The TUI build is cheap enough at 10 000 messages that a fix would be speculative. The follow cost scales with followers, but the callers open one: `mao processes logs -f` ([processes.ts](../../apps/cli/src/commands/processes.ts)) and the stream test, while the TUI screen and the web pane re-read `processes.logs` instead of following ([processes.ts:95](../../apps/tui/src/app/screens/processes.ts#L95), [processes.ts:24](../../plugins/processes/src/ui/processes.ts#L24)). The next measurement that could turn either into a real finding, in order: a trace of `mao processes logs -f` on an idle process splitting the 3.5 ms per poll between the supervisor call and the file read; a TUI draw profile with 10 000 real messages, wrapping and a resize, to see whether the 7 ms appears inside a visible frame budget. Only then is there a before to compare an after against.

## Claim status after this run

| Claim in this document | Status |
| ---------------------- | ------ |
| `tui-timeline.ts` builds in 0.13 ms median / 0.38 ms p95 at 1 000 and 2.24 / 7.61 ms at 10 000 (reported for an Apple M4, Node 24.11.1) | **Not reproduced.** Same script shape, different machine and Node: this host prints 0.42 / 1.9 ms at 1 000 and 7.3 / 16.7 ms at 10 000, so roughly three times the M4 median and two to five times its p95, which is what a WSL2 guest on a 2019 desktop part should cost against an M4. The M4 figures stay unverified. |
| TUI builds every timeline item before the viewport picks rows | **Verified by reading** the source: `timelineItems` ([timeline.ts:400](../../apps/tui/src/app/timeline.ts#L400)) maps all messages, `TranscriptViewport.visible` ([view.ts:93](../../apps/tui/src/app/view.ts#L93)) selects afterwards. The earlier wording named a `transcriptOf` that does not exist. |
| Web transcript already windows its rows | **Verified by reading** [thread-view.ts:1020](../../apps/web/src/web/views/thread-view.ts#L1020): it renders `visible.items`. |
| A follow costs about 3.5 ms of CPU per poll per idle follower | **Measured**, as a linear fit over four points on this host, parent process only; the split between the supervisor call and the file read is **unmeasured**. |
| dshfiles commit messages, their percentages (2 026 → 4 renders, ~70 → 17 commits/s, 5.85 → 0.28 MB, 60 → 31 publications) and every maocode analogy in the tables | **Unverified.** Read from commit messages and file statistics only; not one diff was re-read for this run, and no maocode seam was traced. |
| The prior report's 150 ms target and its web claims | **Unverified and out of scope**; the source file is not in any repository. |

## Decision test and gate

Against [principles decision test](../../PRINCIPLES.md#L94-L109): (1–2) replaceable operation/contribution, no Cordis/native fork; (3) meaningful capabilities share the exposed operation across channels, while local view geometry stays local; (4–5) local no service and portable adapters for distributed use; (6) streams recover and replay without loss; (7) authorization precedes caching, key scope and invalidation prevent cross-principal leaks; (8) trace and failing correctness tests; (9) bounded resources and measured before/after, disabled feature incurs no meaningful cost; (10–11) implement only a demonstrated bottleneck, not speculative cache or architecture; (12) retain discoverable controls and recovery hints. Each candidate remains conditional until these checks pass. In particular, coalescing or retained views change freshness/memory and require explicit budgets; immutable shared runtime must not change plugin generation semantics.

**Measurement protocol:** establish named hardware/load, build and dataset; report cold/warm median/p95, variance, CPU/RSS and payload/DOM or allocations as relevant. Compare identical workloads and correctness first, one change at a time. The prior report's 150 ms target is not proof against the existing stricter plan budgets. No maocode win is established: the two benches above were run once, they compare nothing, and their only actionable next step is the attribution trace named in [Reproduction](#reproduction-two-benches-on-this-host-2026-11-29). Web prior art and alternative libraries were not researched; before implementation compare the installed primitives and alternatives and check provenance/license. Only the two benches were run for this document; no test, typecheck or format suite covers it.
