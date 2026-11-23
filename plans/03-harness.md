# The agent harness

Priority (user, 2026-11-23): **build the best harness possible**. Platform work is justified only where the harness or a ratified invariant needs it. The harness is the first product composition: every feature below is a plugin, and none needs to load in the minimal profile.

## Capability inventory

`dshfiles` column: existing plugin packages under `~/dev/dshfiles/plugins/@dshfiles` matched by name. These matches are a starting point for the reuse audit, not a verified audit.

| Domain            | Capability                                                                                        | dshfiles today                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Agent loop        | Turn loop, tool calls, streaming, interruption, steering                                          | `agent-loop`, `session-controller`                                                                                            |
| Context           | Context management and compaction, prompt caching, token accounting per turn                      | `context-compaction`, `usage`                                                                                                 |
| Agents            | Named agents, presets, role prompts, subagents, delegation, background jobs                       | `agents`, `agent-preset`, `tool-subagent`, `background-jobs`                                                                  |
| Goals             | Long-running goals, continuation rounds, stall detection                                          | `goal-tool`, `goal-stall-guard`                                                                                               |
| Models            | Model picker, reasoning effort, fallback chains, multiple providers and accounts                  | `model-selection`, `model-effort-picker`, `ai-accounts`                                                                       |
| Threads           | Persistence, search, branching, undo, export/import, transfer, share                              | `session-persistence-jsonl`, `session-search`, `session-undo`, `thread-transfer`, `thread-share`                              |
| Run control       | Queue, steer, pause/resume/skip/retry, approvals, crash recovery, run inspector, traces           | `queue-reorder`, `traces`, `activity-timeline`, `request-messages`                                                            |
| Tool permissions  | Approval modes, per-tool policies, ask-user questions                                             | `policies`, `tool-ask-user`, `agent-questions`, `user-questions`                                                              |
| Tools             | bash, fs, apply-patch, web search/fetch, tool search, MCP servers/endpoint, skills                | `tool-bash`, `tool-fs`, `apply-patch`, `web-search-brave`, `web-fetch-readable`, `tool-search`, `mcp-servers`, `mcp-endpoint` |
| Scheduling        | Scheduled prompts, project automations, checks                                                    | `schedule`, `project-automations`, `project-checks`                                                                           |
| Collaboration     | Agent communication, mentions, inbox, multiplayer threads                                         | `agent-communication`, `mentions`                                                                                             |
| VCS / workspaces  | JJ/Git isolation per thread/agent, integration coordinator, worktrees, pull requests, diff review | `jj-integration`, `jujutsu`, `jj-cli`, `git-worktrees`, `git-cli`, `pull-requests`, `diffs-review`                            |
| Memory            | OptMem, personal/team/project memory, worktree memory                                             | `optmem-core`, `memory`, `worktree-memory`                                                                                    |
| Work management   | Backlog, Kanban, Jira/Notion/GitHub/Linear                                                        | `backlog`, `backlog-jira`, `backlog-notion`                                                                                   |
| Files / artifacts | Attachments, deliverables, image/HTML/mermaid preview, whiteboard                                 | `attachment-gallery`, `deliverables`, `image-preview`, `html-render`, `mermaid-diagrams`, `whiteboard`                        |
| Interfaces        | CLI, TUI, Foldkit web UI, PWA, phone access, command palette, SDK, ACP                            | `pwa`, `phone-access`, `phone-pairing`, `command-palette`, `rich-composer`                                                    |
| Notifications     | Desktop/mobile notifications, activity history                                                    | `thread-sidebar` (notification history)                                                                                       |
| Secrets           | Secret catalog, credential ports                                                                  | `secret-catalog`, `credential-port`                                                                                           |
| Analytics         | Tokens, cost, latency, failures, plugin/skill activity                                            | `agent-telemetry`, `usage`                                                                                                    |
| Compatibility     | opencode compat, multi-host, remote runners                                                       | `opencode-compat`, `multi-host`, `cordis-client-runner`                                                                       |

Assistant direction for the main ones (T:1840–1860, `PREFERRED`): preserve CLI DX and command compatibility; reuse OptMem behind portable storage; preserve JJ isolation and the durable integration coordinator; fold pause/resume/skip/retry into durable execution; generalize session recovery into runtime primitives; keep existing data and configuration compatible where practical, migrating incrementally. The user's own words were only "the best parts of my current astahmer/dshfiles (with the CLI etc)" (T:1681).

## Performance budgets

`DECIDED` 2026-11-23 as targets, not measurements. The reference hardware is `OPEN`; benchmark before asserting.

| Metric                    | Target   |
| ------------------------- | -------- |
| Warm CLI start            | < 50 ms  |
| Cold CLI start            | < 200 ms |
| Cached thread switch (UI) | < 50 ms  |
| Local plugin HMR          | < 500 ms |
| Minimal profile idle RSS  | < 50 MB  |
| Mandatory local services  | 0        |

Measured (poc/startup, Apple M4, Node 24.11.1): running sources takes 435 ms (the `effect` barrel import dominates); a rolldown bundle with the compile cache takes 46 ms warm and 50 MB; `bun build --compile --bytecode` takes 21 ms and 23 MB. After moving to Effect platform services (no `node:*`), the Node bundle + compile cache measured 55–68 ms warm and about 53 MB, just over the budget, under heavy machine load; `bun --compile --bytecode` stayed at 28–45 ms and about 31 MB. Distribution (`PREFERRED`): a bun-compiled binary for releases and the Node bundle for development and `npx`; Perry stays `CANDIDATE` until it passes a correctness suite. Reference hardware: Apple M4.

How (T:1832): lazy plugin activation, precompiled manifests, lazy imports. The minimal CLI never imports the web server, React compatibility, the cluster, or unused provider SDKs. Operations without contributions cost one map lookup.

## First milestone (`DECIDED` 2026-11-23)

**A local daily driver that replaces dshfiles for the user**, built on the operation kernel, plus one spike each for federation and remote execution. Acceptance:

1. Boot a minimal local CLI in under 200 ms, with embedded storage and no services.
2. Run an agent end-to-end: loop, tools, compaction, JJ workspace isolation, OptMem.
3. Every harness behavior used by the CLI and UI goes through operations; one plugin replaces `threads.list` and another decorates `threads.create` without touching callers; `explain` shows the plan.
4. Hot-reload a native plugin during an active run without breaking it.
5. Kill and restart the harness without losing committed progress.
6. Load one existing DSH plugin unmodified, or migrate it with the migration skill.
7. Two users (or a user and a remote agent) in the same thread.
8. Spike: execute a tool on a second machine and recover from a disconnected worker at a safe checkpoint.
9. Spike: two installations share one thread without merging databases.
10. Deploy the same contracts to a VPS and to Cloudflare Durable Objects with Alchemy (see [07-deployment-storage.md](07-deployment-storage.md)).

Items 1–7 are the daily-driver bar; 8–10 de-risk the architecture.
