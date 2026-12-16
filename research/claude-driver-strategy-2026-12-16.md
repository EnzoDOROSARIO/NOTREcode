# How are we driving Claude: keep wrapping the CLI, move to the Agent SDK, or hybrid, and native vs harness-only tools per agent?

Owner question, 2026-12-16: "how are we? are we still confident we picked the best strategy/architecture? check the <7d session history".

This is a read-only review. Evidence comes from the live installation's SQLite (`~/.notrecode/data/notrecode.sqlite`,
read-only), thread records and `git log` on this checkout, primary sources fetched today, and one `ask-council` decision
round (default seats, artifacts kept outside the repo in `/tmp/council-claude-driver`).

## Answer in one paragraph

**Keep the strategy, adjust the hardening focus, do not switch to the Agent SDK now.** Confidence in the near-term choice
is **high** (council median **8/10**, seats 7, 9, 8); confidence in the 6-month shape is **medium-high** (hybrid: CLI
wrapper default, absorb SDK semantics/features where they win, add an API-key SDK adapter only when a trigger fires); and
confidence on the **public-product terms** is **low until the owner decides** who may use subscription-backed profiles.
The 7-day record shows the failures are **harness orchestration** (lease/liveness ownership, wake adoption, warm-session
attach/replay, delivery journaling), not stream-json decoding. Moving the driver to the Agent SDK would remove none of
those because the SDK still spawns and supervises the same `claude` CLI subprocess. Native Claude Code tools stay the
default; harness-only tools (`--tools '' --strict-mcp-config`) stay a per-agent opt-in, first aimed at unattended
background/wake agents after the subagent-row dedupe lands.

## 1. What the last 7 days show (2026-12-09..16)

### Runs and failure reasons (seen: `runs` and `run_events` tables, read-only)

| Kind                                    | Completed | Failed | Cancelled | Running now |
| --------------------------------------- | --------: | -----: | --------: | ----------: |
| `agent.external.claude-code`            |       417 |     25 |         3 |           0 |
| `agent.external.claude-code.background` |       315 |      0 |         0 |           0 |

Failed turn reasons (final lifecycle reason per run, 25 total):

| Reason                                                                 | Runs |
| ---------------------------------------------------------------------- | ---: |
| keeper closed the connection before the CLI ended                      |    7 |
| process ended while running (stranded/orphaned)                        |    5 |
| no Claude account can take a strict turn: quota unknown (5 s CLI read) |    5 |
| `shell.environment` ResolutionError (serve booted from `$HOME`)        |    4 |
| invalid input, missing key (`after` / `sessionId`)                     |    2 |
| CLI never started                                                      |    1 |
| dispatched, outcome never journaled                                    |    1 |

A further 13 restart-stop lifecycle events named `sessions-*` / `sessions-dsh` plugins that were no longer loaded after
the rename; those runs were later repinned/retried. Zero Claude runs are running or stranded now.

### Churn and the incidents behind the numbers (seen: `git log`, thread records)

- **161 commits touched `plugins/agent-runtimes` in 7 days** (95 of them fixes). That is the strongest signal in this
  review: the plugin is where the product's complexity currently lives.
- **Orphaned runs when a helper process dies.** `notre mcp serve` drove delegated runs; when its client ended, the lease
  was released while the row stayed `running`, and `journal.lapsedRuns` only selected `owner IS NOT NULL`, so the sweep
  could not see the row. A live `notre serve` also _failed_ lapsed runs instead of resuming them because boot recovery
  only watched runs reported at boot. Fixed by `3c9d021f29` (`plugins/runs/src/journal.ts:467`, `:511`;
  `plugins/runs/src/runs-plugin.ts:2001`) and by `4b1f6f7062` (`apps/cli/src/runtime.ts:321` — only a real server takes
  over a home). Incident threads: `737537e1`, `e8979713`.
- **A one-shot `notre mcp serve` ran boot recovery beside the live server.** It adopted the server's runs, re-armed its
  pending wake (`plugins/agent-runtimes/src/plugin.ts:79,348,511`), cut live warm readers off, and saw none of the live
  turns. Fixed by `4b1f6f7062` / `a48a8b6b40`. Same family: the person's next message joined a wake run via `activeRun`
  (`plugins/agent-runtimes/src/plugin.ts:140`) although a wake only reads its session, so the message never reached the
  CLI (`a48a8b6b40`, thread `77c9093f`).
- **Wake + live turn on one warm session displaced each other.** The keeper's newest-attach-wins rule closed the older
  reader; 7 of the 25 failures were "keeper closed connection before CLI ended". Fixed by `63fd1e251b` (reader/controller
  split in `plugins/agent-runtimes/src/keeper/client.ts:217` and `keeper-main.ts:232-239`), `63396f166f` (adopt a wake
  after server stop) and `961eae3ab4` (settle a displaced warm turn from spooled answers).
- **Driverless runs stayed running silently.** A failed background-work signal logged only at debug level and left a run
  running 8.5 h; fixed by `05f2b52783`. A takeover's 30 s timeout cut an adopted warm turn and stopped its CLI; fixed by
  `7e55468a2c`.
- **Attribution and replay of CLI-owned subagents.** Empty `Subagent` threads came from `task_started` (`local_bash`)
  creating a thread before checking whether the event had any message part (`protocols.ts:269` → old `turn.ts:928-933`;
  fixed `5fb507c00b`, 248 empty threads archived). **Duplicate subagent rows are still open today** in thread `0bb94006`:
  a warm CLI replays an earlier `Agent` call under the next wake run's step stamp, so `delegation.running` reads one call
  from several recent turns; a dedupe keyed by originating turn/tool-use id is in flight. Also in flight today:
  **queue double-send / stuck "Sending" under host load** (thread `d9b80ede`).
- **Route loss.** A fresh wake copied the thread route field by field, refusing agent-only threads and switching
  agent+route threads to the default agent (`6bb1eb3160`, `plugins/triggers/src/pipeline.ts:49`).
- **Tool-source fallback already has a written trigger.** `plans/31-deferred.md` keeps native tools today; reopen when
  two consecutive CLI releases break a conformance row passthrough cannot absorb, a chaos cell stays red for lack of CLI
  control, or the owner wants one tool/approval model.
- **Warm sessions are measured, still opt-in.** R16 numbers (`plans/work/runtime-hardening.md`): warm saves ~2.8 s CLI
  startup per follow-up (0.9–1.0 s vs 3.7–3.8 s), tokens/cost within 1%. Warm stays off by default until the conformance
  - chaos + idle-reap promotion gate (`R9`) is green.

### What was borrowed from t3code since the comparison (seen: commits and research)

- Subagent display: read-only provider subagent view/tab and thread-list child rows (`research/subagents-display-2026-12-11.md`,
  `2a32403791`, `e16c01c6e1`).
- Fresh-session continuation brief: budgeted selection + pointer to the rest (`5773d6f77d`, README:405, references t3code
  portable handoffs).
- Sticky last-picked model per browser (`42fc079005`), thread workspace root / workspace-lease idea in
  the 2026-12-16 serve-project-independent research note (owning thread, local `bd4d3858`), Codex app-server protocol mapping
  (`plugins/agent-runtimes/src/protocol-codex-app-server.ts:22`), six-hour idle thread threshold (`d06132cd52`).
- **Not borrowed** despite the earlier conclusion: the Agent SDK itself (no dependency), typed SDK message types (our
  Effect Schema `ClaudeLine` decoders remain hand-written), CLI `forkSession`/`resumeSessionAt` (thread fork still copies
  messages; no CLI session fork), and t3code's replay recorder (we built our own capture + `fake-claude.mjs` replay in
  `dd3a5cf49c` / `5dd25a4bf9`).

## 2. Alternatives re-checked from primary sources (seen vs recall)

| Alternative / claim              | Seen today, primary source (2026-12-16)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Recall / not re-verified                                                                                                                                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Agent SDK package         | npm `@anthropic-ai/claude-agent-sdk` latest **0.3.350**, published 2026-12-16T19:44Z; GitHub releases list 0.3.346 (12-11), 0.3.347 (12-14), 0.3.348 (12-15), 0.3.349/350 (12-16); raw `CHANGELOG.md` says 0.3.350 is parity with Claude Code v2.1.350, plus `forkSession()` fixes, session copying, `settingsDelivery`, prewarm, etc.                                                                                                                                                                                                                                                                                                           | Whether any 0.3.35x change breaks a caller; not tried in this repo.                                                                                                                                                    |
| Agent SDK architecture           | Docs overview: "A library that runs the Claude Code binary"; hosting doc: `query()` "spawns and supervises a `claude` CLI subprocess over stdio"; one session = one subprocess; transcripts live in `~/.claude/projects/` or `CLAUDE_CONFIG_DIR/projects/`; `SessionStore` mirrors transcripts across hosts; `resume`, `forkSession`, `resumeSessionAt`, `sessionStore`, streaming input, `canUseTool`, hooks, `settingSources` (raw typescript.md / sessions.md / streaming-vs-single-mode.md / permissions.md).                                                                                                                                | Restart/adoption semantics under our keeper model (the docs do not claim process survival across app restarts); performance vs our wrapper.                                                                            |
| Agent SDK terms                  | Docs overview note verbatim: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods..." License section: SDK use is governed by Anthropic Commercial Terms. Commercial Terms fetched: "Services under these Terms are not for consumer use... including to power products and services Customer makes available to its own customers and end users"; resale/competing-product restriction. Consumer Terms fetched: individual Claude.ai/Pro use; no reselling Services. | Whether _self-hosted, single-owner_ use of official CLI profiles (our current mode) or an SDK adapter with subscription OAuth is permitted; whether Anthropic grants approval for our product shape. Not legal advice. |
| t3code current main              | GitHub API: latest commits 2026-12-16 21:04 UTC. `apps/server/package.json` still `@anthropic-ai/claude-agent-sdk` `^0.3.321`. Current `ClaudeAdapter.ts` uses `query`, `forkSession`, `resumeSessionAt`, `permissionMode`, `canUseTool`, `pathToClaudeCodeExecutable`; `record-claude-agent-sdk-replay-fixture.ts` exists.                                                                                                                                                                                                                                                                                                                      | Its runtime behavior; local checkout is 2026-12-05 (`6c0626ae6`).                                                                                                                                                      |
| DSH / dshfiles                   | Prior repo research (`research/cli-as-model-bridge-2026-12-07.md`, `plans/work/runtime-hardening.md` §5): `claude -p --tools '' --strict-mcp-config` with DSH's own prompt and tools over an MCP bridge.                                                                                                                                                                                                                                                                                                                                                                                                                                         | Not re-read today; this is repo evidence, not a fresh upstream fetch.                                                                                                                                                  |
| Installed CLI vs our conformance | `claude --version` = **2.1.346**. Our fixtures cite `testedVersions: ['2.1.314', '2.1.332']` (`plugins/agent-runtimes/src/protocols.ts:681`). SDK 0.3.350 tracks 2.1.350.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Shape changes between 2.1.332 and 2.1.346; not captured yet.                                                                                                                                                           |
| pi (forbidden)                   | Prior decision: own loop calling the API with a claude.ai OAuth token; rejected by golden rule 7 (subscription only through official CLI).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Not re-checked upstream.                                                                                                                                                                                               |

**Marking:** "seen" means a 2026-12-16 fetch of the package registry, GitHub raw/API, or code.claude.com markdown
docs, quoted here; "recall" means known from earlier notes or unverified in this session and must not be treated as proof.

## 3. Council (`ask-council`, decision round)

One round, default seats (all answered; round accepted by `node --run council:check -- /tmp/council-claude-driver/round.json`,
`round counts: decision, 3 seats`). Prompt saved at `/tmp/council-claude-driver/prompt.txt`; answers verbatim beside it.

| Seat                      | Score | Pick                                      | Key condition                                                                                                                                                                                                          |
| ------------------------- | ----: | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Opus 5.5 (medium)  |  7/10 | C — "A now, borrow from the SDK later"    | Copy SDK _semantics_ (`resumeSessionAt`/fork recovery, `canUseTool`-style approval, SessionStore idea) without moving the driver; add an SDK adapter only for API-key, non-subscription agents if one earns it.        |
| GPT 6.3 Astra (medium)    |  9/10 | C — A for 1–2 weeks, C for 6 months       | SDK still spawns Claude; typed streaming alone is not enough. Flips to B only if subscription compatibility is confirmed, SDK survives the same restart/adoption chaos matrix, and a prototype removes lifecycle code. |
| DeepSeek 4.1 Flash (high) |  8/10 | C — keep CLI default, harness-only opt-in | Every named root cause is harness orchestration; hybrid must mean SDK features adopted without moving the driver, not two drivers now.                                                                                 |

Council findings folded into the recommendation:

1. **Keep the CLI wrapper now (A).** None of the 25 failures is a stream-json parse problem; the SDK would keep the same
   subprocess lifecycle. A second driver now costs room the 161-commit/week runtime does not have.
2. **Hybrid means semantics/features, not two drivers (C).** Copy or adopt `resumeSessionAt`/fork/recovery semantics,
   `canUseTool`-style approval, and a session-store style handoff; an SDK adapter is only justified for API-key agents or
   when the existing fallback trigger fires.
3. **Tools: native default, harness-only per-agent opt-in.** Opus: ship the opt-in now, first aimed at unattended
   background/wake agents. Astra: retain native everywhere now; harness-only candidates are deterministic background and
   cross-provider agents needing unified approvals. Flash: native default; opt-in after the dedupe lands. Agreed switch
   triggers: two consecutive CLI releases break an unabsorbable conformance row, a chaos cell needs CLI control, native
   row attribution keeps breaking, or the owner wants one approval model.
4. **Next revisions the seats converged on:** (a) one-shot `notre mcp serve` never boot-recovers/adopts/arms a wake, with a
   chaos cell; (b) dedupe replayed subagent/tool calls by originating session + `tool_use_id`; (c) close the 2.1.346
   conformance gap; (d) journal outcome before acknowledging/exiting and resume on keeper-closed/process-ended; (e) reconcile
   ambiguous queue sends.
5. **Biggest underweighted risk:** Opus and Flash said **terms** (subscription-backed profiles serving threads whose owner
   differs; both CLI and SDK carry the same exposure); Astra said **silent delivery corruption** (zero stranded runs does
   not prove zero swallowed/duplicated messages) with terms as a hard constraint. Cheapest measurements: tag each run with
   auth mode, profile owner and session owner and alert on mismatch; daily reconciliation of accepted messages vs logical
   deliveries.

## 4. Recommended course (keep / adjust / switch)

**Keep** the wrapped official CLI + keeper/warm architecture as the Claude driver. **Keep** native Claude Code tools as
the default. **Adjust** where the evidence points:

1. **Make "only a real server owns recovery" one invariant with a chaos cell.** One-shot `notre mcp serve` must never run
   boot recovery, adopt runs, or arm a wake while a live server owns the home (`apps/cli/src/runtime.ts:321`;
   `plugins/agent-runtimes/src/plugin.ts:79,348,511`). This kills the orphaned-run, wake-swallow and closed-connection
   family at the root.
2. **Land the in-flight subagent dedupe keyed by origin + `tool_use_id`** (`plugins/delegation/`), and keep empty-thread
   creation after the parts check (`plugins/agent-runtimes/src/turn.ts:932`). Add a regression fixture with a warm turn
   followed by a wake that replays the same `Agent` call.
3. **Close CLI drift before it breaks passthrough.** Capture fixtures for installed Claude Code 2.1.346 and add them to
   `testedVersions` (`protocols.ts:681`); keep the periodic shape check. If two releases in a row break a conformance row,
   that is the documented trigger to evaluate harness-only tools / SDK adapter.
4. **Journal the outcome before ack/exit and map keeper-closed / process-ended to resume-with-session where safe.**
   This targets the 13 combined failures in those two classes and the lost-outcome class.
5. **Add the per-agent tool-source setting, off by default (native),** with harness-only (`--tools '' --strict-mcp-config`)
   available for background/wake agents first; measure whether it reduces CLI-owned attribution bugs before changing any
   default.
6. **Add the two cheap measurements:** per-run auth mode / profile owner / session owner, and a daily delivery
   reconciliation (accepted messages with zero or multiple deliveries, oldest unresolved). Tag harness vs CLI failure
   causes per 100 runs weekly; if the harness share does not fall after 1 and 4, the state machine is the problem, not the
   driver.
7. **Land the two local `serve` commits** (`8e689ab508`, `bd4d3858a8`) in their owning thread; this review rebases onto `main@origin` and neither touches nor pushes them.

**Do not switch** to the Agent SDK now; **do not** make harness-only tools the default; **do not** add an SDK adapter until
a trigger fires or API-key agents earn one.

## 5. Decisions and open questions

Orchestrator decisions, 2026-12-16 (recorded so the recommendation is not left ambiguous):

1. **Q1 Product scope and terms — OPEN for the owner.** Is NOTREcode only for your own accounts/self-hosted, or will it
   offer claude.ai login to other people? The Agent SDK docs explicitly disallow third-party products offering claude.ai
   login/rate limits without approval (Agent SDK docs overview), and the Commercial Terms govern the SDK. This decision
   changes the acceptable architecture (official CLI profiles vs API-key SDK adapter vs seeking approval) more than any
   code choice.
2. **Q2 Warm sessions — DECIDED: stay opt-in until the R9 promotion gate is green.** The measured ~2.8 s saved per
   follow-up does not yet outweigh the warm attach/reader/replay failure mode.
3. **Q3 Tool ownership — DECIDED: native Claude Code tools default everywhere; harness-only tools
   (`--tools '' --strict-mcp-config`) stay a per-agent opt-in, off by default.**
4. **Q4 Priority — DECIDED: the queue double-send/stuck "Sending" bug (thread `d9b80ede`) and duplicate subagent rows
   (thread `0bb94006`) land first; both are in flight.**
5. **Q5 Failure review cadence — DECIDED: the weekly failure review (25 failed / 445 turns this week, split harness vs CLI)
   and the delivery reconciliation query fold into the self-improve loop cadence.**
