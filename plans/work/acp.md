> Status (2026-11-27): **Landed**. A (stdio agent), B (`mao acp`): pvnlstsr, ourwrpym.

# Plan: `mao acp`, maocode as an Agent Client Protocol agent (VISION §10.12, plans/14 I10)

## 1. Goal and evidence

Zed, Cursor and Goose start an ACP agent as a subprocess (`agent_servers.<name> = { type: "custom", command, args }`,
[Zed docs](https://zed.dev/docs/ai/external-agents.md#custom-agents)) and talk JSON-RPC 2.0, one JSON object per line, on its stdio.
maocode has no ACP agent (`plans/14-gap-audit.md:111` I10 `missing`). Add `mao acp`: an ACP v1 agent whose sessions are
maocode threads and whose prompts are `messages.send` + `agent.run` turns. Answers to tool-call permission requests become
`runs.approve` and `runs.reject`. Streamed `agent.events` become `session/update` notifications.

Evidence measured on 2026-11-25:
1. Spec: ACP v1 is current (`curl -sL https://agentclientprotocol.com/protocol/v1/overview.md`). Baseline agent methods are `initialize`, `session/new`, `session/prompt` and the `session/cancel` notification. Optional ones are `session/load` (`loadSession`) and `session/list` (`sessionCapabilities.list: {}`, now stable). The client must implement `session/request_permission`; `session/update` is a notification. The full list is in `methods.d.ts` of the SDK.
2. SDK: `npm view @agentclientprotocol/sdk version` → `2.12.0`, published 2026-11-24T15:20Z. It has a peer dependency on `zod ^3.25.76 || ^4` (`npm view zod version` → 4.6.7). The 2.x client API is `acp.client({name}).onRequest(acp.methods.client.session.requestPermission, ctx => …).onNotification(acp.methods.client.session.update, ctx => …).connectWith(acp.ndJsonStream(writable, readable), async ctx => ctx.request(acp.methods.agent.initialize, {...}))`, with handler params on `ctx.params`. I checked this in the tarball's `dist/v1/stable/bindings.d.ts:93-136,337-353,616`.
3. References:
   1. opencode implements ACP in `~/.references/opencode/packages/cli/src/acp/*` (about 3k lines) on `@agentclientprotocol/sdk` 1.6.0. It is Promise-based, imports `node:stream`, and its glue uses `Effect.tryPromise`, the pattern our rules forbid.
   2. t3code has an Effect-native `effect-acp` package (`~/.references/t3code/packages/effect-acp`, MIT, Effect 4.1.5). It has a 10k-line generated schema plus a 1.1k-line protocol on `effect/rpc`, and it is private and unpublished.
   3. codex has no ACP: `grep -rIl -i "agent.client.protocol\|\bacp\b" ~/.references/codex` returned nothing.
4. The maocode analogue is `mao mcp serve`: the `apps/cli/src/commands/mcp.ts:19-35` `serve` wires `withCliRuntime`, a lazy `import('@maocode/mcp')` and `Layer.launch(layerStdio(...))`. The turn driver is `apps/cli/src/turn.ts:202-272` `runTurn`, which subscribes to `agent.events`, then runs `messages.send`, `agent.run {wait:false}`, `untilResting` and `settle`, where `settle` calls `runs.get` and then `runs.approve` or `runs.reject`.

**Adopt / port / build: BUILD a small Effect-native agent and ADOPT the official SDK as a test oracle only (devDependency).**
The reasons:
1. The runtime stays Effect Schema with no `node:*` import and no zod in production code.
2. The official client in the e2e test checks our wire shapes against the upstream zod schemas, so this is conformance proof for free.
3. Porting effect-acp means more than 11k lines for the handful of messages we serve. Its schema can replace ours later, when the ACP-client runtime (H2 "pi/ACP") needs the whole protocol.

The schema subset is hand-written. Its provenance is ACP schema v1 (`@agentclientprotocol/sdk@2.12.0/schema/v1/schema.json`), and it goes in the README.

**Opt-in vs default: `mao acp` ships enabled and inert.**
1. It is a command that nothing runs until an editor spawns it, and it is lazy-imported like `mcp serve`, so it adds zero CLI boot cost (golden rule 10).
2. It spends tokens only when the user prompts from the editor (Writing plugins rule 1 is satisfied).
3. Caller identity is the installation's default participant, the same as `mao -p`. Stdio is spawned by the user's own editor under the user's OS account, so it has the same trust as the CLI.
4. Approvals keep the installation's policy, and every `Ask` reaches the editor as `session/request_permission`.

**Golden rule 3:** ACP is a channel, like MCP. It adds no business operation: every behavior it triggers is an existing
operation (`threads.create/get/list`, `messages.send/list`, `agent.run/interrupt`, `runs.get/approve/reject`, `agent.events`,
`runs.watch`). Nothing new to expose.

## 2. Wire mapping (both chunks rely on it)

| ACP | maocode |
|---|---|
| `initialize` | Reply `{protocolVersion: 1, agentCapabilities: {loadSession: true, promptCapabilities: {image:false, audio:false, embeddedContext:true}, sessionCapabilities: {list: {}}}, agentInfo: {name:'maocode', title:'maocode', version:'0.1.0'}, authMethods: []}` |
| `session/new {cwd, mcpServers}` | Resolve `cwd`. If `cwd` is not the served project or a directory inside it, return error `-32602` with "maocode serves <project>; start `mao acp` from <cwd> or set MAOCODE_PROJECT". Otherwise call `threads.create {title:'ACP session', project}` and return `{sessionId: thread.id}`. `mcpServers` are ignored (gap, §8). |
| `session/load {sessionId}` | `threads.get`. ThreadNotFound returns `-32602` with "list sessions with session/list". Replay every `messages.list` page in ascending order (`limit:500`, loop while `next !== null`): `Text` parts from `author.kind === 'agent'` become `agent_message_chunk`, other `Text` parts become `user_message_chunk`, `ToolCall` becomes `tool_call` (status `completed`), `ToolResult` becomes `tool_call_update` (`failed` if `isError`, else `completed`). Then reply `{}`. |
| `session/list {cwd?, cursor?}` | `threads.list {project, cursor?}`, mapped to `{sessions: [{sessionId: id, cwd: project, title, updatedAt: new Date(updatedAt).toISOString()}], nextCursor?: next}` |
| `session/prompt {sessionId, prompt[]}` | Each `text` block becomes a `Text` part. A `resource_link` block becomes a `Text` part reading `@<uri>`, and a `resource` block with a `text` field becomes a `Text` part with that text. Run the turn (§3). The response is `{stopReason}`. |
| `session/cancel {sessionId}` | `agent.interrupt {runId: active[sessionId], reason:'cancelled from the ACP client'}` |
| `agent.events` TextDelta / ReasoningDelta | `agent_message_chunk` / `agent_thought_chunk` `{content:{type:'text', text}}` |
| ToolCalled | `tool_call {toolCallId: callId, title, kind, status:'pending', rawInput: input}` |
| ToolFinished | `tool_call_update {toolCallId, status: isError ? 'failed' : 'completed'}` |
| Run parked `waitingApproval` | `session/request_permission {sessionId, toolCall:{toolCallId: lastApprovalCallId ?? pending.key, title: pending.reason}, options:[{optionId:'approve', name:'Allow once', kind:'allow_once'},{optionId:'reject', name:'Reject', kind:'reject_once'}]}`. `selected approve` calls `runs.approve {runId, approval: key}`. Any other outcome calls `runs.reject`; an unknown outcome is never treated as approval (spec §Security). `cancelled` calls `agent.interrupt`. |
| Run terminal | The stop reason comes from TurnFinished (`stop`→`end_turn`, `max-steps`→`max_turn_requests`, `interrupted`→`cancelled`, `rejected`→`end_turn`). A run that is `cancelled` replies `cancelled`. A run that is `failed` returns error `-32603` with message `"run <id> failed: <reason>; inspect it with mao runs show <id>"`. |

Tool kinds (`kindOf(operationId)`):
1. `fs.read`, `fs.list` and `fs.glob` map to `read`.
2. `fs.grep` and `*.search` map to `search`.
3. `fs.write`, `fs.edit` and `fs.patch` map to `edit`.
4. `shell.*` and `processes.*` map to `execute`.
5. `web.*` maps to `fetch`.
6. Anything else maps to `other`.

The title is `operationId`, plus `: <command|path>` when the input has a string `command` or `path` field.

## 3. Fixed public contract of `@maocode/acp` (chunk B codes against it)

```ts
// plugins/acp/src/index.ts
export interface AcpServeOptions {
  readonly kernel: KernelShape
  readonly project: string           // absolute; session cwd must equal it or sit inside it
  readonly agent?: string            // forwarded to agent.run
  readonly model?: string            // forwarded to agent.run
}
/** Serves ACP on the process stdio until stdin ends. Diagnostics go to stderr; stdout carries only JSON-RPC lines. */
export const serveStdio: (options: AcpServeOptions) => Effect.Effect<void, never, Stdio.Stdio | Path.Path>
```

## 4. Chunk A, executor 1: the plugin (`plugins/acp/**` only)

Workspace: `node tooling/agent-workspace/main.ts acp-plugin`, then run `pnpm install` there.

A1. Create `plugins/acp/package.json`, copying `plugins/prompt-stash/package.json`:
1. Set `"name": "@maocode/acp"` and `exports {".": "./src/index.ts", "./schema": "./src/schema.ts"}`.
2. dependencies: `@maocode/kernel`, `@maocode/threads`, `@maocode/runs`, `@maocode/agent-loop` (all `workspace:*`) and `effect: catalog:`.
3. `@effect/vitest` comes from the root `package.json:34`, so do not add it. devDependencies: `@maocode/storage-sqlite` and `@maocode/runtime-contracts` (`workspace:*`), `@effect/platform-node: catalog:`.
4. Check with `pnpm install && node --run lint:cycles`, which must print no cycle.

A2. `plugins/acp/src/schema.ts`: Effect Schema for the §2 messages only. Use `Schema.Struct` with `Schema.optionalKey` and `Schema.Literals`. Excess keys such as `_meta` are ignored on decode by default.
1. Inbound: `InitializeRequest{protocolVersion:Int, clientCapabilities?, clientInfo?}`, `NewSessionRequest{cwd:String, mcpServers:Array(Json)}`, `LoadSessionRequest{sessionId, cwd, mcpServers}`, `ListSessionsRequest{cwd?, cursor?}`, `PromptRequest{sessionId, prompt: Array(ContentBlock)}`, `CancelNotification{sessionId}`, `RequestPermissionResponse{outcome: Union(Struct{outcome:Literal('cancelled')}, Struct{outcome:Literal('selected'), optionId:String})}`.
2. `ContentBlock`: a union on `type`, covering `text{text}`, `resource_link{uri,name}`, `resource{resource:{uri, text?}}`, `image{data,mimeType}` and `audio{data,mimeType}`. Image and audio decode but are refused with `-32602` "image prompts are not supported by maocode's ACP agent yet; paste text or a file link".
3. Outbound: `SessionUpdate`, a union on `sessionUpdate` covering `agent_message_chunk`, `user_message_chunk`, `agent_thought_chunk`, `tool_call` and `tool_call_update` with the §2 fields; `ToolKind` and `ToolCallStatus` are literal sets copied from schema v1. Also `StopReason` (`end_turn|max_tokens|max_turn_requests|refusal|cancelled`).
4. Export only what `agent.ts` and the tests import (knip caps a new workspace at 0).
5. Check with `node --run typecheck`.

A3. `plugins/acp/src/json-rpc.ts`: a bidirectional NDJSON JSON-RPC peer. Model it on `plugins/mcp/src/stdio-transport.ts:30-110` (a pending `Map<id, Deferred>`, one bounded output `Queue`, and `Stream.decodeText`, `Stream.splitLines` and `Stream.filter(non-blank)` on input).
1. Decode each line once with `Schema.decodeUnknownEffect(Schema.fromJsonString(Envelope))`, where `Envelope = Struct{jsonrpc: Literal('2.0'), id?: NullOr(Union(String, Number)), method?: String, params?: Json, result?: Json, error?: Struct{code:Int, message:String, data?:Json}}`.
2. Classify each envelope:
   1. `method` with `id` is a request.
   2. `method` without `id` is a notification.
   3. `result` or `error` with `id` is a response to a pending request.
   4. Anything else gets `{id:null, error:{code:-32600}}`.
3. `export class AcpRpcError extends Schema.TaggedError<AcpRpcError>()('AcpRpcError', {code: Schema.Int, message: Schema.String})`.
4. API: `makePeer({input: Stream<Uint8Array, unknown>, output: Sink<void, string, unknown>, requests: Record<string, (params: unknown) => Effect<unknown, AcpRpcError>>, notifications: Record<string, (params: unknown) => Effect<void>>})`. It returns `{request(method, params): Effect<unknown, AcpRpcError>, notify(method, params): Effect<void>, done: Effect<void>}`; `done` resolves when stdin ends.
5. Each inbound request is forked with `Effect.forkScoped`, because a `session/cancel` must be handled while `session/prompt` is still in flight. An unknown method gets `-32601 "Method not found: <m>"`. A handler defect is caught with `Effect.catchCause` and becomes `-32603` (the message is the pretty cause, first line only).
6. One span per inbound request: `Effect.withSpan('acp request', {attributes: {method}})`, with no payloads.
7. The test is `plugins/acp/test/json-rpc.test.ts`, written with `@effect/vitest` `it.effect`. Drive the peer with `Stream.fromQueue(inputQueue)` and a `Sink.forEach` that pushes into an output queue (t3code `makeInMemoryStdio` pattern, `~/.references/t3code/packages/effect-acp/src/_internal/stdio.ts:24-45`). It must cover:
   1. A request is answered with the same `id`.
   2. An unknown method returns `-32601`.
   3. A garbage line returns `-32600` with `id: null`.
   4. `peer.request` resolves when the test writes the matching response line.
   5. A slow request does not block a notification sent after it. Use a `Deferred` the notification handler completes; no sleeps.
8. Before/after: the file fails with module-not-found before A3 and passes after.
9. Check with `pnpm exec vitest run plugins/acp/test/json-rpc.test.ts`.

A4. `plugins/acp/src/prompt-turn.ts`: the ACP turn. Adapt `apps/cli/src/turn.ts:145-272` (`settle`, `untilResting`, `runTurn`) and keep the same order:
1. Subscribe to `agent.events` (`Stream.filter(isAgentProgress)`) and wait for `subscribed`.
2. Call `messages.send`, then `agent.run {threadId, wait:false, agent?, model?}`.
3. Record `active.set(sessionId, runId)`.
4. Fork a follower of `runs.watch`.
5. Run a detached driver: `untilResting`, then a `settle` loop whose `decide` is `peer.request('session/request_permission', …)` decoded with `RequestPermissionResponse`.
6. Map `ApprovalNeeded.callId` into a `Ref`, so the permission request names the tool call.
7. Wait for `turnFinished` (bounded at 5 s, as in turn.ts:262) and then compute the stop reason.
8. Every update goes through `peer.notify('session/update', {sessionId, update})`. Updates go out in order: serialize them with a `Semaphore(1)`, as `sequencedEmitter` does (turn.ts:275).
9. Header comment: "Adapted from apps/cli/src/turn.ts runTurn; extracting one shared driver is tracked in plans/14 I10." Do not import `apps/cli`, because plugins never depend on apps.
10. Span: `Effect.fn('acp prompt')`.

A5. `plugins/acp/src/agent.ts`: build the handler maps from §2 and the per-connection state `active: Map<sessionId, runId>`.
1. Errors from kernel invokes map to `AcpRpcError(-32603, "<tag>: <hint>")`. Use the operation error's `hint` field when it has one, so every error says how to recover.
2. `serveStdio` (in `src/index.ts`) takes `Stdio.Stdio`, builds a `makePeer({input: stdio.stdin, output: stdio.stdout(), …})`, waits on `done`, and runs `Effect.scoped`.
3. Check with `node --run typecheck`.

A6. `plugins/acp/test/agent.test.ts`, in-process with no model. Build the kernel with `makeKernel([threadsPlugin, runsPlugin()])` and `node({filename:':memory:'})` plus `NodeServices.layer` (copy the setup from `plugins/inbox/test/lag.test.ts:17` and `plugins/mcp/test/harness.ts:8-13`). Drive `serveStdio` through `Stdio.layerTest({stdin: Stream.fromQueue(q), stdout: () => Sink.forEach(...)})`.
1. `initialize` returns `protocolVersion 1` and `loadSession true`.
2. `session/new` with `cwd` = the project returns a `sessionId` that `threads.get` finds.
3. `session/new` with `cwd` = `/elsewhere` returns `-32602`, and its message contains `mao acp`.
4. `messages.send` posts two text parts to that thread. Then `session/load` emits two `user_message_chunk` updates before its response `{}`.
5. `session/list` includes the session with the title `ACP session`.
6. Before/after: it fails with module-not-found before A5 and passes after.
7. Check with `pnpm exec vitest run plugins/acp/test/agent.test.ts`.

A7. `plugins/acp/README.md` covers:
1. What the plugin does: the §2 table, condensed.
2. The Zed snippet `{"agent_servers":{"maocode":{"type":"custom","command":"mao","args":["acp"]}}}`.
3. Provenance: ACP schema v1 via `@agentclientprotocol/sdk@2.12.0`, and the turn adapted from `apps/cli/src/turn.ts`.
4. The limitations from §8.

A8. Run `node --run lint`, `node --run lint:unused` and `node --run fmt`. Commit is the lead's job. Report the change id, because chunk B rebases onto it.

## 5. Chunk B, executor 2: CLI entry, e2e test, docs

Workspace: `node tooling/agent-workspace/main.ts acp-cli`. Write B1-B3 against §3 at once. Before you run anything, `jj rebase -d <chunk A change id>` (ask the lead for it) and run `pnpm install`.

B1. `apps/cli/package.json`:
1. dependencies: add `"@maocode/acp": "workspace:*"`, in alphabetical order.
2. devDependencies: add `"@agentclientprotocol/sdk": "2.12.0"` and `"zod": "4.6.7"`, exact.
3. Check with `pnpm install`, which must exit 0. If a `minimumReleaseAge` refusal appears, use `2.9.1`, which is older than 3 days, and note it.

B2. `apps/cli/src/commands/acp.ts` mirrors `commands/mcp.ts:19-35`: `withCliRuntime(({kernel}) => Effect.flatMap(Effect.promise(() => import('@maocode/acp')), acp => acp.serveStdio({kernel, project, agent, model})), {pluginLoad: 'config'})`.
1. Get `project` from `projectPath` (`apps/cli/src/project.ts`).
2. Export `export const acp = { serve }`.

B3. `apps/cli/src/cli.ts`:
1. Next to `const mcp = …` (line 1042), add a `Command.make('acp', {agent: Flag.optional(Flag.String('agent')) …, model: …}, config => run(() => import('./commands/acp.ts'), module => module.acp.serve({...})))`, piped through `described('acp')`.
2. Register it in the root list beside `mcp(generated)` (line 1908).
3. In `apps/cli/src/command-table.ts`, add after the `mcp serve` row (line 600): `{ path: 'acp', summary: 'Serve maocode as an Agent Client Protocol agent on stdin/stdout (Zed, Cursor, Goose: command "mao", args ["acp"]).', target: ops(...turnOperations, 'agent.interrupt', 'runs.approve', 'runs.reject'), json: 'not applicable (ACP JSON-RPC on stdout)', repl: false }`.
4. Check with `pnpm exec vitest run apps/cli/test/contract.test.ts apps/cli/test/completions.test.ts`, which must pass. Before B3, the new command fails the table parity test in `contract.test.ts:64-70`; this shows B3 is needed.

B4. `apps/cli/test/acp.system.test.ts`: the real e2e. It is `it.live` with a 60 s timeout ("spawns the real CLI, which boots every capability").
1. Scratch dirs come from the `workspace` helper in `apps/cli/test/headless.system.test.ts:56-68`; copy it.
2. The script file uses per-conversation `match` turns (`apps/cli/src/scripted.ts:13-16`):
   1. `{match:'^approve me', text:['Running.'], toolCalls:[{name:'shell_run', params:{command:'echo hi'}}]}` and `{match:'^approve me', text:['Done.']}`.
   2. `{match:'^reject me', toolCalls:[{name:'shell_run', params:{command:'echo no'}}]}` and `{match:'^reject me', text:['Understood.']}`.
   3. `{match:'^cancel me', toolCalls:[{name:'shell_run', params:{command:'echo x'}}]}`.
3. Spawn `node apps/cli/src/main.ts acp` with `ChildProcess.make(...)` and env `MAOCODE_HOME`, `MAOCODE_PROJECT`, `MAOCODE_SCRIPTED_MODEL`. It is one process shared by the whole test (AGENTS: share spawned processes).
4. Bridge to WHATWG streams without `node:*`:
   1. `readable = Stream.toReadableStream(child.stdout)`.
   2. `writable = new WritableStream<Uint8Array>({ write: chunk => Effect.runPromise(Queue.offer(stdinQueue, chunk)) })`, where the child's `stdin: Stream.fromQueue(stdinQueue)`.
   3. Check the exact `ChildProcess.make` stdin option against `~/.references/effect-4.1.0/packages/effect/src/unstable/process` or the installed `effect/process` types.
5. Use `acp.client({name:'maocode-e2e'})` with two handlers:
   1. A `session/update` handler that pushes `ctx.params` into an array.
   2. A `requestPermission` handler that reads the session's mode from a `Map<sessionId, 'approve'|'reject'|'cancel'>`. It answers `selected approve`, `selected reject`, or (for cancel) first fires `ctx.agent.notify(methods.agent.session.cancel, {sessionId})` and then returns `{outcome:{outcome:'cancelled'}}`.
6. Inside `connectWith`, wrapped as `Effect.promise(() => app.connectWith(...))`: the SDK is Promise-only, and this is test code at the boundary. Assert:
   1. `initialize({protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities:{}})` returns `protocolVersion 1` and `agentCapabilities.loadSession === true`.
   2. Approve: `session/new {cwd: project, mcpServers: []}`, then `prompt [{type:'text', text:'approve me'}]`. The response has `stopReason === 'end_turn'`. The updates contain, in order, `agent_message_chunk` "Running.", a `tool_call` with `kind 'execute'`, a `tool_call_update` with `status 'completed'` and the same `toolCallId`, and `agent_message_chunk` "Done.". The permission handler was called once, and its `toolCall.toolCallId` equals that id.
   3. Reject: on a new session with `'reject me'`, the response has `stopReason 'end_turn'` and a `tool_call_update` with `status 'failed'`. If the observed run actually ends `failed` and the prompt errors, stop and report to the lead with the run state. Do not weaken the assertion.
   4. Cancel: on a new session with `'cancel me'`, `stopReason === 'cancelled'`. Then `mao runs list --json` from a second spawned `mao` (reuse the `mao` helper of `headless.system.test.ts:18-54`) shows a `"cancelled"` run.
   5. `session/list {}` returns all 3 sessions.
   6. `session/load` on the approve session replays `user_message_chunk` "approve me" and `agent_message_chunk` "Done.".
   7. A wrong `cwd` on `session/new` rejects with a `RequestError` whose message includes `mao acp`.
7. Evidence (golden rule 9): when `MAOCODE_SCREENSHOTS=1`, write the collected JSON-RPC updates to `apps/cli/artifacts/acp-session.json` with `FileSystem.writeFileString`.
8. Before/after: the test fails before B2/B3 (the CLI rejects `acp` as an unknown command and the SDK `initialize` rejects on a closed stream) and passes after.
9. Check with `pnpm exec vitest run apps/cli/test/acp.system.test.ts`, which must report 1 passed. Run it alone; under load the boot is slow.

B5. Docs:
1. `plans/14-gap-audit.md:111`: set I10 to `partial`, with evidence `plugins/acp`, `apps/cli/test/acp.system.test.ts` and remaining "session-scoped MCP servers, images, modes ↔ agents, slash commands, shared turn driver".
2. `plans/14-gap-audit.md:282` (H23): remove "no ACP" and add "ACP agent (`mao acp`)".
3. `plans/14-gap-audit.md:675` (10.12): change ○ to ◐.
4. `VISION.md:208`: change `○` to `◐` and append "`mao acp` serves sessions, prompts, permissions and history; editor-supplied MCP servers, images and modes are not wired yet."
5. `plans/03-harness.md:32` stays.
6. Run `node --run fmt`.

## 6. Do NOT touch

1. Another session's uncommitted files: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md` and `.agents/skills/real-model-ui-qa/**`.
2. `apps/cli/src/turn.ts`, `turn-render.ts` and `repl/headless/chat` commands: read them, never edit them.
3. `plugins/mcp/**` and `plugins/agent-loop/**`, `plugins/runs/**`, `plugins/threads/**` source: contracts are imported, not changed. If a contract is missing, stop and report.
4. Chunk A touches only `plugins/acp/**` and `pnpm-lock.yaml`. Chunk B touches only `apps/cli/{package.json, src/cli.ts, src/command-table.ts, src/commands/acp.ts, test/acp.system.test.ts, artifacts/acp-session.json}`, `plans/14-gap-audit.md`, `VISION.md` and `pnpm-lock.yaml`.
5. Lead: `apps/cli/src/cli.ts`, `command-table.ts`, `apps/cli/package.json`, `plans/14` and `VISION.md` are likely shared with other wave-5 tasks, so merge them by hand.

## 7. Done criteria (run in B's workspace after rebasing on A)

1. `pnpm exec vitest run plugins/acp/test` → 2 files passed.
2. `pnpm exec vitest run apps/cli/test/acp.system.test.ts` → 1 passed. Run it alone.
3. `pnpm exec vitest run apps/cli/test/contract.test.ts apps/cli/test/completions.test.ts apps/cli/test/generated.test.ts` → all pass.
4. `pnpm exec vitest run packages/transport/test/no-node-imports.test.ts` → pass.
5. `node --run typecheck` → 0 errors.
6. `node --run lint` → exit 0: no ratchet overrun, no cycle, and knip within caps.
7. `node --run fmt:check` → clean.
8. Manual check, optional and not required: add the Zed snippet, open the agent panel, prompt "say hi". Report it as `Unverified` if it was not done.

## 8. Known gaps (record them, do not build them)

1. **Editor-supplied `mcpServers` are ignored.** ACP says agents MUST support stdio MCP. Mapping them to `mcp.servers.add` would add installation-wide, persisted servers, which breaks "nothing implicitly shared". A session-scoped MCP attach needs a seam in `plugins/mcp`, so the lead must decide. `mcpCapabilities` stays unadvertised (http/sse false).
2. Images and audio are refused with a recovery hint, and the `promptCapabilities` flags say so.
3. `session/set_mode` (ACP modes ↔ `agents.list`), `available_commands_update` (exposed operations as slash commands), `plan` updates (agent-plan plugin), `fs/*` and `terminal/*` client delegation, and `session/resume` and `session/close` are all left for later.
4. The turn driver is adapted, not shared, with `apps/cli/src/turn.ts`. A follow-up extracts it into `@maocode/agent-loop`.

## 9. Traps

1. Use `node --run <script>`, not `pnpm run`, because pnpm 12 reinstalls before each `pnpm run` after a dependency edit. Pass arguments after `--`.
2. The default test timeout is 2 s. In-process tests must not spawn anything. Only `acp.system.test.ts` spawns, with a 60 s timeout and a stated reason. Under load, rerun a timed-out system test alone before you debug it.
3. No `sleep`. Wait on Deferreds and queues, or the run's `runs.watch` lifecycle.
4. Write stdout only through the peer. Any `Console.log` in the `mao acp` path corrupts the protocol, so diagnostics go to stderr only.
5. Decode the `Envelope` once. A `Schema.Union` of Request and Notification structs is ambiguous because excess keys are ignored. Classify by key presence after decoding one envelope.
6. ACP `sessionCapabilities.list` must be the object `{}`, not `true` (schema v1 `SessionListCapabilities`).
7. Spec: on cancel, the agent MUST reply to `session/prompt` with `cancelled`, not with an error. Catch the interrupt path and return `cancelled`.
8. No `node:*` imports, including in the test: `no-node-imports.test.ts` also scans dynamic imports. Use `Stream.toReadableStream` and a `WritableStream` (both web globals).
9. No `as` casts on decoded wire data. Decode with Schema, then read the fields.
