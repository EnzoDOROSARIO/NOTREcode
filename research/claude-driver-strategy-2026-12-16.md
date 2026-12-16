# How are we driving Claude: keep wrapping the CLI, move to the Agent SDK, or hybrid, and native vs harness-only tools per agent?

Owner question, 2026-12-16: "how are we? are we still confident we picked the best strategy/architecture? check the <7d session history".
Follow-up: "shouldn't we unify all harness CLIs (claude included) through one common interface so each is just an adapter, and unify the tools too? NOTREcode should not feel provider/harness dependent: the experience should be close whatever the model, provider or CLI."

This is a read-only review. Evidence comes from the live installation's SQLite (`~/.notrecode/data/notrecode.sqlite`,
read-only), thread records and `git log` on this checkout, primary sources fetched today, and two `ask-council` decision
rounds (default seats, artifacts kept outside the repo in `/tmp/council-claude-driver` and `/tmp/council-claude-driver-unify`).

## Answer in one paragraph

**Keep the strategy, adjust the hardening focus, do not switch to the Agent SDK now.** Confidence in the near-term choice
is **high** (council median **8/10**, seats 7, 9, 8); confidence in the 6-month shape is **medium-high** (hybrid: CLI
wrapper default, absorb SDK semantics/features where they win, add an API-key SDK adapter only when a trigger fires).
The terms question is settled by the owner's scope: NOTREcode is a public open-source, self-hosted harness; it never logs
in on Claude's behalf, users sign in through the official `claude` CLI, so it is within the terms and the ToS concern is
dropped.
The 7-day record shows the failures are **harness orchestration** (lease/liveness ownership, wake adoption, warm-session
attach/replay, delivery journaling), not stream-json decoding. Moving the driver to the Agent SDK would remove none of
those because the SDK still spawns and supervises the same `claude` CLI subprocess. Native Claude Code tools stay the
default; harness-only tools (`--tools '' --strict-mcp-config`) stay a per-agent opt-in, first aimed at unattended
background/wake agents after the subagent-row dedupe lands. The owner also asked to unify every harness CLI behind one
adapter contract and unify the tool experience; §6 records what exists, the gap, a staged plan, and its council check.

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

| Alternative / claim              | Seen today, primary source (2026-12-16)                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Recall / not re-verified                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Agent SDK package         | npm `@anthropic-ai/claude-agent-sdk` latest **0.3.350**, published 2026-12-16T19:44Z; GitHub releases list 0.3.346 (12-11), 0.3.347 (12-14), 0.3.348 (12-15), 0.3.349/350 (12-16); raw `CHANGELOG.md` says 0.3.350 is parity with Claude Code v2.1.350, plus `forkSession()` fixes, session copying, `settingsDelivery`, prewarm, etc.                                                                                                                                                                            | Whether any 0.3.35x change breaks a caller; not tried in this repo.                                                                         |
| Agent SDK architecture           | Docs overview: "A library that runs the Claude Code binary"; hosting doc: `query()` "spawns and supervises a `claude` CLI subprocess over stdio"; one session = one subprocess; transcripts live in `~/.claude/projects/` or `CLAUDE_CONFIG_DIR/projects/`; `SessionStore` mirrors transcripts across hosts; `resume`, `forkSession`, `resumeSessionAt`, `sessionStore`, streaming input, `canUseTool`, hooks, `settingSources` (raw typescript.md / sessions.md / streaming-vs-single-mode.md / permissions.md). | Restart/adoption semantics under our keeper model (the docs do not claim process survival across app restarts); performance vs our wrapper. |
| t3code current main              | GitHub API: latest commits 2026-12-16 21:04 UTC. `apps/server/package.json` still `@anthropic-ai/claude-agent-sdk` `^0.3.321`. Current `ClaudeAdapter.ts` uses `query`, `forkSession`, `resumeSessionAt`, `permissionMode`, `canUseTool`, `pathToClaudeCodeExecutable`; `record-claude-agent-sdk-replay-fixture.ts` exists.                                                                                                                                                                                       | Its runtime behavior; local checkout is 2026-12-05 (`6c0626ae6`).                                                                           |
| DSH / dshfiles                   | Prior repo research (`research/cli-as-model-bridge-2026-12-07.md`, `plans/work/runtime-hardening.md` §5): `claude -p --tools '' --strict-mcp-config` with DSH's own prompt and tools over an MCP bridge.                                                                                                                                                                                                                                                                                                          | Not re-read today; this is repo evidence, not a fresh upstream fetch.                                                                       |
| Installed CLI vs our conformance | `claude --version` = **2.1.346**. Our fixtures cite `testedVersions: ['2.1.314', '2.1.332']` (`plugins/agent-runtimes/src/protocols.ts:681`). SDK 0.3.350 tracks 2.1.350.                                                                                                                                                                                                                                                                                                                                         | Shape changes between 2.1.332 and 2.1.346; not captured yet.                                                                                |
| pi (forbidden)                   | Prior decision: own loop calling the API with a claude.ai OAuth token; rejected by golden rule 7 (subscription only through official CLI).                                                                                                                                                                                                                                                                                                                                                                        | Not re-checked upstream.                                                                                                                    |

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
5. **Biggest underweighted risk:** Astra said **silent delivery corruption** (zero stranded runs does not prove zero
   swallowed/duplicated messages). Opus and Flash raised terms; the owner's scope below settles it (self-hosted open-source
   harness, users sign in through the official CLI, no claude.ai login offered by NOTREcode), so that concern is dropped.
   Cheapest measurement: daily reconciliation of accepted messages vs logical deliveries.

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
6. **Add the delivery-reconciliation measurement:** daily count of accepted messages with zero or multiple deliveries and
   the oldest unresolved. Tag harness vs CLI failure causes per 100 runs weekly; if the harness share does not fall after 1
   and 4, the state machine is the problem, not the driver.
7. **Land the two local `serve` commits** (`8e689ab508`, `bd4d3858a8`) in their owning thread; this review rebases onto `main@origin` and neither touches nor pushes them.

**Do not switch** to the Agent SDK now; **do not** make harness-only tools the default; **do not** add an SDK adapter until
a trigger fires or API-key agents earn one.

## 5. Decisions and open questions

Orchestrator decisions, 2026-12-16 (recorded so the recommendation is not left ambiguous):

1. **Q1 Product scope and terms — DECIDED (owner, 2026-12-16): NOTREcode is a public open-source harness
   (github.com/astahmer/NOTREcode) that people self-host, like t3code; it never logs in on Claude's behalf — users sign in
   through the official `claude` CLI — so it is within the terms. The ToS concern is dropped.**
2. **Q2 Warm sessions — DECIDED: stay opt-in until the R9 promotion gate is green.** The measured ~2.8 s saved per
   follow-up does not yet outweigh the warm attach/reader/replay failure mode.
3. **Q3 Tool ownership — DECIDED: native Claude Code tools default everywhere; harness-only tools
   (`--tools '' --strict-mcp-config`) stay a per-agent opt-in, off by default.**
4. **Q4 Priority — DECIDED: the queue double-send/stuck "Sending" bug (thread `d9b80ede`) and duplicate subagent rows
   (thread `0bb94006`) land first; both are in flight.**
5. **Q5 Failure review cadence — DECIDED: the weekly failure review (25 failed / 445 turns this week, split harness vs CLI)
   and the delivery reconciliation query fold into the self-improve loop cadence.**

## 6. Should every harness CLI and tool surface share one interface?

Owner, 2026-12-16: "shouldn't we unify all harness CLIs (claude included) through one common interface so each is just an
adapter, and unify the tools too? NOTREcode should not feel provider/harness dependent: the experience should be close
whatever the model, provider or CLI."

**Direction: yes, unify the behavioral contract, tool catalog/approval lifecycle and presentation; keep execution
adapter-specific.** Do not flatten provider strengths into a lowest common denominator. Capabilities that exceed the
baseline (native tools and sandboxing, per-call approvals, live steer, warm sessions, native subagents, reasoning,
rate limits and accounts) stay first-class where an adapter has them and show a visible, declared fallback elsewhere.
One council round validated the direction and adjusted the order (median 8/10; seats 7, 9, 8; artifacts kept outside the
repo in `/tmp/council-claude-driver-unify`).

### What exists today (seen in this tree)

- **Common operation and durable-run layer:** `agent.run`, `agent.steer`, `agent.queue.*`, `agent.interrupt`, `runs.*`,
  approvals, questions, usage, threads and delegation are already provider-neutral. External CLIs run as
  `agent.external.<agent>` durable runs under one keeper registry and one MCP gateway
  (`plugins/agent-runtimes/src/builtin-plugins.ts:45`; Command Code registers through
  `plugins/agent-runtimes/src/commandcode-runtime.ts:213`). Each built-in is already an extension through the `Protocols`
  registry (`plugins/agent-runtimes/src/protocols.ts:790`).
- **Adapter port:** `ExternalProtocol` (`packages/agent-runtime-contracts/src/protocol.ts:128`) declares binary, args,
  stdin, `parseLine`, images, `promptOnSession`, `permissionPrompt`, `toolViews`, `asksQuestions`, `gatewayEnvironment`,
  `environment`, `withoutGlobalInstructions`, `report`, `testedVersions`. `ExternalEvent`
  (`packages/agent-runtime-contracts/src/events.ts:29`) normalizes Text, Reasoning, ToolCall/ToolResult, Usage, Subagent
  Started/Ended, Trigger, Failure, RateLimits and Unhandled. Built-ins: `claude-code`, `codex`,
  `codex-app-server`, `opencode`, `copilot`, `vibe`, `pi` (`plugins/agent-runtimes/src/protocols.ts:765`).
- **Tool rows:** the common `ToolView` contribution and generic fallback already exist (`packages/runtime-contracts/src/tool-view.ts`,
  `plugins/agent-runtimes/src/tool-views.ts`); adapters declare names, summaries and groups as data, and the timeline
  renders through them. Native CLI tools execute in the CLI; harness tools reach Claude, Codex and OpenCode only through
  `notre mcp serve` (`plugins/agent-runtimes/src/mcp-gateway.ts`, `builtin-plugins.ts` gateway flags), each protocol
  writing its MCP config in its own form (`protocols.ts` `claudeGatewayArgs`/`codexConfigArgs`,
  `protocol-opencode.ts` `gatewayEnvironment`). There is no per-agent native vs harness-only tool-source setting yet.
- **What stays adapter-specific today:**
  1. **Warm sessions and live steering are Claude-only:** `claudeSessions`/idle/background-pin options
     (`packages/agent-runtime-contracts/src/runtime-options.ts:39-47`), warm recovery gated on `isClaudeCode`
     (`plugins/agent-runtimes/src/contributions/warm.ts:8`, `claude-session.ts`, `plugin.ts:258`); Codex queues steering
     (`plugin.ts:889`); on a CLI turn `agent.steer now` queues for the next turn (`plugins/agent-runtimes/src/contributions/steering.ts`) rather than
     writing live stdin.
  2. **Approvals and questions:** a mid-turn ask channel exists only for Claude stdio (`protocols.ts:644`
     `permissionPrompt`) and Codex app-server JSON-RPC (`protocol-codex-app-server.ts:62`); other protocols have only the
     thread's approval-mode switch. `asksQuestions` is declared only for Codex; a question's approval card is a
     protocol-specific contribution (`plugins/agent-runtimes/src/contributions/views.ts`, `tool-views.ts`).
  3. **Subagents:** `ExternalEvent` `Subagent` is emitted by Claude Code and Codex; OpenCode child sessions show under
     their turn; other adapters emit none. `delegation` reads these through `plugins/delegation/src/turn-children.ts` and
     `plugins/agent-runtimes/src/subagent-threads.ts`; identity and dedupe bugs sit here (duplicate rows, empty
     `Subagent` threads).
  4. **Sessions, accounts and limits:** each CLI has its own resume flags, session markers, account profile, quota
     windows, reasoning/effort mapping, instructions switch and failure hint; for example Claude reports rate-limit
     events, Codex `exec` reports none. Per-CLI profiles stay adapter-owned and are not being unified here.
  5. **Timeline/presentation:** normalized events and `ToolView` data are shared, but the declared tool vocabulary,
     group words, icons, plan/todo availability and failure wording differ per CLI; generic fallback exists but no
     scenario suite compares the same workflow across adapters.

### Gap to a harness-agnostic experience

1. **Capabilities are implicit code branches, not declared data.** `isClaudeCode`, `queuesSteering`,
   `asksQuestions` and `promptOnSession` are fixed at build or plugin time, not resolved per runtime, CLI version, thread
   mode, account or worker; an unavailable capability has no common "unknown" state or fallback count.
2. **No single tool-source contract.** There is no per-agent `native | harness | both` choice, no common tool catalog,
   collision/identity rule or approval authority for harness tools; only three CLIs get the MCP gateway, and harness-only
   is impossible where native tools/sandbox cannot be disabled. A harness tool could double-execute or bypass CLI
   sandboxing if naively added beside native tools.
3. **Action semantics differ by adapter.** Approvals/questions, steering (live vs queued vs next turn), subagents,
   sessions/resume/fork/warm and plans each have adapter-specific behavior and wording; the shell and timeline carry
   special cases rather than reading declared capabilities.
4. **Identity and lifecycle are not replay-safe across adapters.** Subagent/tool identity must be keyed durably by
   originating session + `tool_use_id` + parent call, idempotent across retries, reconnects, resume and adoption; recovery
   and chaos coverage is Claude-heavy.
5. **No parity gate.** There is no shared scenario corpus that runs the same workflow (interrupt, mid-turn steer,
   approval deny, subagent spawn, resume after kill, remote drop) on every adapter and asserts the same visible states,
   words and actions; a third-party protocol ships without a versioned conformance kit.

### Staged plan (council-adjusted)

Order: capabilities + parity harness first, subagent identity next, approvals/steering then sessions/keeper, tool-source
last as opt-in. Every stage adds its parity scenarios and ships with failing-first tests; no agent-id branches enter
core; page layout or component styling changes are called out in each revision body (this doc makes none).

1. **S0 — Declared capabilities + parity harness.** Add a `capabilities` schema to `ExternalProtocol` / runtime options:
   approvals (`per-call | mode-only`), questions, steer (`live | queued | next`), sessions (`per-turn | warm | server`,
   resume/fork), subagents (`events | none`), tools (`native | mcp-gateway | harness-only`), images, plans, rate limits
   and global-instruction switch. Resolve effective capabilities per turn/runtime (CLI version, thread mode, account,
   local vs worker; `unknown` explicit). Add one scenario table and fake-CLI adapters for every built-in plus the native
   loop as reference; operations and UI read the declaration, not protocol ids. Each fallback is a structured event and
   counter. This stage is the exit gate for all later ones.
2. **S1 — One subagent identity and model.** Key native CLI subagents and harness-delegated children by durable
   `(origin session, tool_use_id, parent call)`, idempotent under replay/retry/adoption; dedupe rows, create a child
   thread only once it has content, render both kinds through the same row and actions. Adapters with no native subagent
   events get delegation children through the same model. Regression fixtures replay the duplicate-row and empty-thread
   incidents across adapters.
3. **S2 — Unified approvals, questions and steering semantics.** One live-approval/question wait path and one visible
   result for every adapter; declared fallback (mode-only ask, queue instead of live steer) is explicit words and an
   event, never silent. Any protocol with a live channel can implement it; the approval card is data-driven. `agent.steer`
   returns one outcome vocabulary and timeline wording across adapters; scenarios run on Claude, Codex app-server and a
   mode-only CLI.
4. **S3 — Generalize session modes, keeper and recovery.** Declare per adapter whether turns are per-turn, warm or
   server-session; generalize keeper/warm/recovery only where an adapter proves its own chaos cells (adopt, kill, wake,
   steer, remote drop); align fresh-cause, session-owner and cross-restart behavior. Warm stays opt-in until R9-style
   gates pass; per-CLI accounts remain adapter-owned.
5. **S4 — Tools unification, opt-in last.** One tool-catalog/source contract per agent: `native` default; `harness-only`
   only where the adapter can actually disable native tools and sandbox; `both` explicit with collision names and one
   approval authority. One MCP gateway spec and tool identity/collision policy; adapter supplies only flags, config and
   row view data. Measure quality/approval parity before offering harness-only by default; keep native default
   everywhere until then.

**Measurement:** worst-adapter behavioral parity rate on one fixed workflow corpus (interrupt, queued steering, live
steering fallback, approval deny, subagent spawn, child adoption/recovery), run on fake CLIs in CI and sampled real CLIs
periodically; report the lowest adapter's percentage of expected states, actions, words and explicit fallback events, and
the failure-cause split per adapter. Target zero unexplained mismatches and zero agent-id branches in core.

### Council check for the unification direction

One short `ask-council` decision round, default seats, all answered; accepted by
`node --run council:check -- /tmp/council-claude-driver-unify/round.json` (`round counts: decision, 3 seats`). Prompt
saved at `/tmp/council-claude-driver-unify/prompt.txt`; answers verbatim beside it.

| Seat                      | Score | Position                                                                                                                | Key findings                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------- | ----: | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Opus 5.5 (medium)  |  7/10 | Unify interface and orchestration now, not tool execution yet                                                           | Don't flatten native tools/sandbox, per-call approvals, live steer/warm sessions, native subagents, rate limits. Move parity suite next to S0, subagent identity right after, tool-source last. Static true/false matrix will be wrong: resolve at session start against tested versions and log fallbacks. Need shared tool categories (read/edit/exec/search/web/task/plan) and durable identity/event ordering. |
| GPT 6.3 Astra (medium)    |  9/10 | Yes, unify now: behavioral contract, tool catalog, approval lifecycle and presentation; keep execution adapter-specific | Order S0 → parity → S1 → S2 → S3 → S4. Capabilities need runtime supported/unavailable/unknown states. Tool equivalence can break security (dual tools, approval authority, sandboxing); normalised events need durable correlation/idempotency/terminal states. Measure worst-harness behavioral parity rate.                                                                                                     |
| DeepSeek 4.1 Flash (high) |  8/10 | Unify interface only, not tools yet                                                                                     | Delete parity as a late stage; make it an exit gate for every stage. Pull subagent identity before tool source. Watch capability drift from real CLI behavior, duplicate execution, and a Claude-shaped keeper. State-parity score plus zero agent-id branches in core.                                                                                                                                            |

Agreed changes folded in: parity harness moved to S0 as the permanent exit gate; subagent identity pulled ahead of
approvals/steering and tools; tool-source unification moved last and stays opt-in; capabilities resolved at runtime;
one tool identity/collision/approval rule; native tools and provider strengths never flattened.
