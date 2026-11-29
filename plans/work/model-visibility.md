# Model visibility: which model every thread runs on, and when it changed

2026-11-29. Owner ask: every thread, side chat, delegated child, best-of attempt, remote thread and external runtime shows the model it runs on (provider, model, reasoning effort) and every change of it (old → new, who or why), on every channel.

## Audit (before this change, `main@origin` `f341b452`)

| Kind | Where the model was recorded | Web header / timeline | TUI status / transcript | `mao threads show` / `runs` | MCP / agent tool |
| --- | --- | --- | --- | --- | --- |
| Native thread (`agent.turn`) | Requested model in the run input (`plugins/agent-loop/src/turn.ts` `TurnInput.model`) and per step in the run record (`plugins/agent-loop/src/step-record.ts:14`); answered model only on the `Finish` part and the usage row, never on a message | Chip showed the picker's choice only, `default` otherwise (`apps/web/src/web/main.ts:1346` before); timeline: nothing | Status chip showed the picker choice only (`apps/tui/src/app/view.ts:237` before); transcript: nothing | `threads show`: nothing; `runs show`: requested model inside the input JSON; `runs diff-records`: `model a → b` per step (`plugins/runs/src/records.ts:60`); `runs inspect`: span `model.id` | No read: `agent.context` names the model the *next* call would use, not the history |
| Side chat (`threads.side.*`) | Same as native: it runs `agent.run` (`plugins/side-chat/src/plugin.ts:191`) | as native | as native | as native | as native |
| Delegated child / subagent | Requested model = task model ?? the coordinator turn's (`plugins/delegation/src/plugin.ts:203`), in the child run input only | as native, per child thread; inherited vs overridden invisible | as native | as native | `agent.children` has no model |
| Best-of attempt | Requested model in the `best_of` row (`plugins/best-of/src/plugin.ts:57`, `:367`) | as native | as native | `best-of` status lists the requested model | as native |
| Remote thread (federation) | On the host only; peer reads messages and runs through `peers.thread.*` | nothing | nothing | `runs show` of the remote run shows the host input | nothing |
| External runtime (Claude Code, Codex, Vibe, opencode) | The CLI's `Model` event fed the usage row only (`plugins/agent-runtimes/src/turn.ts:190`) | nothing | nothing | nothing | nothing |

Model changes: picker, `/model`, `agent.run { model }`, `agent-loop.defaultModel` / `reasoningEffort` per thread, `models.reasoningEfforts` defaults and the `models.fallbacks` chain each changed the model silently. A failover left only span attributes (`fallback.from`, `fallback.reason`, `plugins/models/src/models-plugin.ts:148`); no event, no timeline row, no CLI listing.

## What landed

| Gap | Fix | Evidence |
| --- | --- | --- |
| No typed change event | `ModelChange` (Effect Schema: `from`, `to` = `{model, provider, effort}`, `reason` ∈ initial · selected · effort · failover · restored, `by`, `detail`, `runId`) carried as the `agent.model` message extension, persisted with the thread | `plugins/threads/src/model-changes.ts` |
| Native turns never recorded the answering model | The step message carries a change whenever the answering model or effort differs from the thread's last; the first answer records `initial` | `plugins/agent-loop/src/turn.ts:302`, `:400`; `plugins/agent-loop/src/model-record.ts` |
| Failover invisible | `Finish.fallbackFrom { model, reason }` set by the fallback chain; the turn records `failover` with the reason, and `restored` when the requested model answers again | `plugins/models/src/models-plugin.ts:161`, `plugins/models/src/contracts.ts:137` |
| Effort defaults invisible | `Finish.reasoningEffort` is what the provider was asked for, after `models.reasoningEfforts` | `plugins/models/src/provider.ts:363` |
| External runtimes | First answer records the CLI's reported model (else the configured one, else the default with `detail` saying the CLI did not report it) | `plugins/agent-runtimes/src/turn.ts:265` |
| No read on any channel | `threads.model` query: current model, every change, parent edge with the parent's model and `origin` inherited / overridden / own; reads through the kernel so a shared thread's resource id answers with the host's model. Exposed: agent tool, MCP tool, `mao threads model`, palette; in `@default`, members `read`, relay read set | `plugins/threads/src/contracts.ts:346`, `plugins/threads/src/thread-model.ts`, `plugins/mcp/src/harness-exposures.ts:153`, `packages/runtime/src/exposure.ts:40` |
| Timelines | Web and TUI draw each change as a notice row inside the run (`Model a → b (failover: …)`) | `apps/web/src/web/timeline.ts:180`, `apps/tui/src/app/timeline.ts:126` |
| Header / status line | Picked model wins, else the thread's current model (no more bare `default`) | `apps/web/src/web/main.ts:1347`, `apps/tui/src/app/view.ts:239` |
| `mao threads show` | `model <id> · <effort>[ · inherited from <parent>][ · N change(s): mao threads model <id>]` plus `[Model a → b (reason)]` in the transcript lines | `plugins/threads/src/cli/threads.ts:75`, `plugins/threads/src/cli/message-text.ts:24`, `apps/cli/artifacts/threads-show-model.txt`, `apps/cli/artifacts/threads-model.txt` |

Tests (scripted model, no tokens), each failing before the change: `plugins/agent-loop/test/model-visibility.test.ts` (initial · pick · effort; failover with reason, then restored), `plugins/delegation/test/delegation.test.ts` ("a delegated child shows its own model"), `plugins/federation/test/remote-ops.test.ts` ("threads.model of a shared thread"), `plugins/agent-runtimes/test/external.system.test.ts` ("the model the CLI reported"), `apps/web/test/timeline.test.ts`, `apps/tui/test/timeline.test.ts`, `apps/cli/test/thread-model.test.ts`.

## Left open

| Item | Status | Why |
| --- | --- | --- |
| Web header and TUI chip read the loaded message window | DONE | Every native step stamp (`agent.step`) carries the model that answered, and `ModelChanges.currentOf` falls back to it, so the newest page names the model even when its change is older (`plugins/threads/test/model-changes.test.ts`). An external CLI's thread still names it only on the message that changed it |
| `agent.events` carries no model | DECIDED | The change is a durable message part delivered by `messages.watch`; a duplicate live event would be a second source of truth |
| Account rotation on quota (same model, another account) | DEFERRED | Not a model change; `usage` records the account per call |
| A thread older than 5,000 messages with no recorded change restates its model on the next turn | ACCEPTED | `ModelRecord.latest` scans at most 10 pages of 500 |
| Web and TUI screenshots of the notice row | verification debt | Unit tests prove the rows; phone/desktop captures are a plans/17 row |
