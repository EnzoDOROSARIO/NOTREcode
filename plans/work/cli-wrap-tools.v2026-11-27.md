# Plan: bridging host tools into wrapped CLIs (Vibe, and what t3code teaches)

Research done 2026-11-27. Read-only on `~/dev/dshfiles`; no code written.
Targets: `@dshfiles/ai-accounts` (dshfiles) and `plugins/agent-runtimes` (maocode).

## 0. Verdict

1. **Vibe 3.1.5 already speaks ACP** (`vibe-acp`, listed in the ACP registry) and accepts **stdio MCP servers per
   session**; it also has a hidden `vibe-app-server` JSON-RPC (the same shape t3code adopts for Codex, but private).
2. The bridge to build is the one dshfiles already proved for Antigravity: **host = ACP client, host tools = one stdio
   MCP server handed to `session/new`, host ends the step when the agent's `tool_call` names an MCP tool, host's tool
   result releases the held MCP call and continues the same agent prompt**. Vibe's own mutating tools are then narrowed
   by a managed agent profile, so every edit flows through host tools (diffs, approvals, undo).
3. maocode gets the cheaper half: it has no ACP client, so its Vibe runtime keeps `vibe -p --output streaming` and gets
   `mao mcp serve` injected as the session's MCP server (bridge executes tools inline, in the same turn). ACP-client is
   a later, optional upgrade behind the same protocol id.

## 1. What t3code does, per CLI

Common target contract: `OrchestrationV2TurnItem` (`message | reasoning | plan | user_input_request | file_change |
command_execution | file_search | web_search | approval_request | checkpoint | dynamic_tool | subagent`) and
`OrchestrationV2RuntimeRequest` (kind `approval | user_input | dynamic_tool_call | auth_refresh`, status
`pending|resolved`, live/message/not-resumable response capability)
— `~/.references/t3code/packages/contracts/src/orchestrationV2.ts:1415-1440`, `:1900-2040`.

| CLI | Transport | Host tools reach the CLI by | Tool calls/diffs into the UI | Approvals |
| --- | --- | --- | --- | --- |
| Codex | `codex app-server` JSON-RPC over stdio (`packages/effect-codex-app-server/src/{client,protocol}.ts`) | **dynamic tools** (`item/tool/call`) **and MCP** (`mcpServer/tool/call`) — `_generated/meta.gen.ts:124,82,456` | item events (`item/started|completed`) → `file_change` / `command_execution` / `dynamic_tool` (`apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts:5884-5900`) | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `applyPatchApproval` (`meta.gen.ts:119-128`) → `approval_request` item + runtimeRequest; adapter also declares `supportsDynamicToolCallbacks` |
| Claude Code | in-process Agent SDK `query()` (`ClaudeAdapterV2.ts:68,13153`) | `mcpServers` passed in SDK options: one HTTP MCP endpoint `t3-code` with a per-session `Authorization` header and allow-tool list (`ClaudeAdapterV2.ts:2852-2881`) | SDK tool-use/tool-result messages → `file_change` (with `diffStr`)/`command_execution` | SDK `canUseTool` callback per tool call (`ClaudeAdapterV2.ts:12887-13154`) |
| opencode | native `opencode serve` HTTP/SSE client (`packages/provider-opencode/src/server/OpenCodeRuntime.ts`) | same MCP session endpoint | session events → turn items | permission events → runtimeRequest; ACP registry also lists `opencode`/`opencode-v2` (`packages/provider-opencode/src/client.ts:11`) |
| any ACP CLI | one ACP stdio connection (`packages/effect-acp/src/client.ts`, `packages/provider-acp/src/server/adapter.ts`) | `session/new {mcpServers}` **plus** an MCP-over-ACP bridge (`mcpOverAcpBridge.ts`, ACP `mcp/connect`+`mcp/message`) for host-owned MCP servers; host also answers `fs/read_text_file`, `fs/write_text_file`, `terminal/*` client capabilities (`tool_io`, `clientTerminals.ts`, `adapter.ts:7359-7456`) | `session/update` `tool_call`/`tool_call_update` → `file_change` (ACP `FileEditToolCallContent` diffs), `command_execution` (kind `execute`), `dynamic_tool` (MCP calls), search/fetch/read (`adapter.ts:5085-5265`) | `session/request_permission` → `approval_request` turn item + pending runtimeRequest, resolved by a `Deferred` (`adapter.ts:6590-6700`); approval policy is also sent as provider-native policy (Codex: `CodexAdapterV2.ts:852-895`) |

Takeaways that matter for Vibe:

1. Every provider ends up with the same three planes: **tool calls as UI items**, **approvals as first-class requests**,
   **host tools offered to the CLI** (MCP or dynamic tools). No provider "re-runs" the CLI's tool calls; the CLI's own
   tools are reported read-only, only host-provided tools round-trip.
2. ACP is the cheapest universal plane: one transport covers tool calls with real diffs, plans, permissions, terminals.

## 2. What Vibe 3.1.5 actually offers (local install, `vibe 3.1.5`)

Install root: `/nix/store/3wyb66rbyjn9lk5xnzixyl40kq1g0dn6-mistral-vibe-3.1.5/lib/python3.14/site-packages/vibe`.
Docs: [Use Vibe in other IDEs](https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides) (ACP + registry),
[MCP servers](https://docs.mistral.ai/vibe/code/cli/mcp-servers),
[Configuration reference](https://docs.mistral.ai/vibe/code/cli/configuration-reference),
[Work with the CLI](https://docs.mistral.ai/vibe/code/cli/work-with-cli) (headless `--output text|json|streaming`).

### 2.1 Entrypoints

`mistral_vibe-3.1.5.dist-info/entry_points.txt`:

```
vibe             = vibe.cli.launcher:main
vibe-acp         = vibe.acp.entrypoint:main        # ACP agent, public contract
vibe-app-server  = vibe.app_server.stdio:main      # JSON-RPC app server (hidden; ACP wraps it)
```

`vibe-app-server` has the Codex-app-server-like surface (`SERVER_METHODS` in `app_server/protocol.py:128-330`:
`turn/start`, `callback/result`, `session/approvalPolicy/update`, `review/hunks`, `session/context/inject`, client tools).
It is not documented for third parties; treat ACP as the integration contract and app-server as an escape hatch only.

### 2.2 ACP surface (the one to build against)

1. `initialize` stores `clientCapabilities`; client-descriptor capabilities gate which client tools Vibe may delegate:
   `fs.read_text_file`, `fs.write_text_file`, `terminal` (`acp/agent.py:731-760`), implemented in `acp/tool_io.py`
   (read/write/terminal create/wait/output/kill/release).
2. `session/new {cwd, mcpServers[], additionalDirectories}` — **stdio MCP servers are accepted and projected**
   (`acp/agent.py:606-620`, `:324-356`; SSE and ACP-transport MCP are refused with a `ConfigurationError`).
   `load_session` resumes a session id, so a process can be kept per conversation.
3. Modes = **approval policies** (`session/set_mode`, `acp/agent.py:1132-1140`; `_mode_state` `:1757-1761`).
   Config options = `mode`, **`agent` (agent profile)**, `model`, thinking (`:1797-1808`; `session/set_config_option` `:1143+`).
4. Tool calls stream as ACP `tool_call` (start, with `kind`, `locations`, `rawInput`, `content`) then
   `tool_call_update` (output deltas, then final; `FileEditToolCallContent` diffs for edit/write, terminals for shell)
   — `acp/session_updates.py:335-405` (start) and `:411-500` (progress). Start entries are published as
   `HistoryEntryAdded` when they are created (`app_server/_unified_harness_backend_adapter.py:9316`), so a client sees a
   pending tool call **before** the tool finishes.
5. `session/request_permission` is asked for every call the active policy wants confirmed; the answer is one of
   `allow_once`, `allow_always`, `allow_session_exact|directory`, `reject_once` … (`acp/agent.py:959-1010`).
6. `usage_update` carries context used/size **and cost** plus steps/tokens in `_meta` (`:1819-1848`), so tokens and
   dollars work without `export.json`.
7. `session/new` answers `field_meta.workspace_trust` (`:1744-1755`); project `.vibe/config.toml` and `AGENTS.md` only
   apply to a trusted folder.

### 2.3 Configuration levers (no code change to Vibe)

1. `config.toml`: top-level `enabled_tools` / `disabled_tools`, `tools.<name>.permission ∈ {always, never, ask}` (+
   allow/deny lists), `mcp_servers[]` with `transport = stdio|http|streamable-http`,
   `default_approval_policy ∈ {ask, accept-edits, smart-approve, auto-approve}`, `agent_paths`, `default_agent`
   (`vibe config schema`; fields at `core/config/models.py` + `core/agents/models.py:96-120`).
2. Agent profiles `~/.vibe/agents/<name>.toml` (also `agent_paths`) accept `instructions`, `enabled_tools`,
   `disabled_tools`, `tools.*`, model overrides; `approval_policy` is deliberately **not** settable there
   (`core/agents/models.py:96-120`). Built-in profiles use exactly this: `explore` = `enabled_tools = ["grep",
   "read_file", "skill"]` (`:221`).
3. MCP tools are published as `{server_name}_{tool_name}` (`core/tools/mcp/registry.py:433-437`, `alias=server.name`;
   docs). Handing Vibe a server named `dsh` therefore yields `dsh_apply_patch`, `dsh_bash`, `dsh_read`, …
4. Headless: `--output streaming` writes **one JSON object per completed history entry**
   (`message|reasoning|effect|callback|checkpoint|notice`), not per model message; tokens/cost/session id come from
   `export.json` written on exit (`--output-dir`). Confirmed by the current dshfiles/maocode decoders and docs above.

## 3. What the two apps have today

### 3.1 dshfiles (`~/dev/dshfiles`, main `4b9178c6`)

1. `plugins/@dshfiles/ai-accounts/src/vibe-cli.ts` — a **pi-ai model route** (`api: 'vibe-cli'`): one
   `vibe --prompt-file … --output streaming` per DSH step, transcript replayed, answer + reasoning streamed, tokens/cost
   from `export.json`. Its own header says it: "this bridge neither exposes DSH's tools to it nor runs tool calls back".
2. `vibe-provider.ts` registers the route (`VIBE_API = 'vibe-cli'`); `host.ts:353-371` builds the sessions
   (`VibeCliSessions`) next to the Antigravity ones; `provider-routes.ts:194-198` creates one route per account;
   `account-config.ts:89-132` normalizes `vibe` accounts (`homePath`).
3. The precedent to copy: `antigravity-acp.ts` (920 lines) — ACP client (`acp-rpc.ts`, 105 lines), long-lived process
   per conversation with LRU/idle stop, private agent directory, `session/new {mcpServers:[stdio node -e
   MCP_BRIDGE_SOURCE …]}`, DSH tools listed into `tools.json`, calls forwarded over a unix socket
   (`:582-620`, `:690-720`), permission requests answered for MCP tools only (`:559-565`), and the step-boundary
   mechanism: on `toolCall` for an MCP-prefixed tool → pi-ai `toolcall_end`; on `toolsHeld` → step ends `toolUse`
   (`:827-843`); the next DSH request carries the result, releasing the held MCP call inside the same ACP prompt.
4. Catalogue/verification contract for this plugin is `dshx.features.json` (per-feature `boundary`, `deterministicFake`,
   test files) — a bridge feature must add its entries and tests there.

### 3.2 maocode (`thread-410c9f @ main@origin`)

1. `plugins/agent-runtimes`: `agent.run` impl per agent id; Vibe is `protocol-vibe.ts` (headless, `export.json`),
   `infoOf` states the gap: "The CLI runs its own tools; maocode offers it none" (`plugin.ts`). Tool calls from
   `effect` entries become informational `ToolCall`/`ToolResult` thread parts, no approvals
   (`README.md` "How one turn works" §4).
2. `plugins/acp` is an ACP **agent** (server) for maocode: it already maps `tool_call`↔thread parts,
   `session/request_permission`↔`runs.approve`/`runs.reject`, stop reasons, and tool kinds (`plugins/acp/README.md`,
   `plugins/acp/src/*`). Handy as the mapping reference, not reusable as a client.
3. `plugins/mcp`: `mao mcp serve` + Streamable HTTP expose exposed operations as MCP tools; `tools.call` runs under the
   tool's own guards, and `tools.surface mcp` bounds what is listed.

## 4. Recommended bridge

### 4.1 DSH (`@dshfiles/ai-accounts`): a second Vibe route kind, `vibe-acp`

Shape: the route stays a pi-ai model api, but it owns a **long-lived `vibe-acp` process per conversation** and bridges
DSH's tools through the existing stdio MCP bridge. No transcript replay: each step sends only the new user messages to
the same ACP session.

1. **Process**: spawn `vibe-acp` with the account's `VIBE_HOME` (login untouched), cwd = thread cwd, LRU 6 / idle 30 min
   like Antigravity; `session/new` once per conversation, `load_session` on resume.
2. **Tools**: one stdio MCP server per session (`MCP_BRIDGE_SOURCE`, `tools.json` from `getCurrentTools()`, unix
   socket), passed in `session/new.mcpServers` (no file write, no `vibe mcp add`). Tool names arrive as `dsh_<tool>`;
   strip the prefix to get the DSH tool name.
3. **Step boundary**: on `tool_call` for `dsh_*`, emit pi-ai `toolcall_end`; when the bridge socket holds calls and the
   stream is otherwise idle, end the step `toolUse`. Next DSH request carries the tool result → release the held call →
   the same ACP prompt continues. Error the other way: if the ACP session ends, fail the step with the CLI's stderr tail.
4. **Approvals**: two layers, kept single-owner:
   1. DSH's own tool execution approves (bash/fetch guards, `accept-edits` etc.). Set Vibe's MCP tools to `always` in
      the profile so Vibe does not ask for the calls DSH is about to gate.
   2. For Vibe's *own* tools (reads, web, todo), DSH answers `session/request_permission` from the current approval
      policy: allow for read-only kinds, reject otherwise — or set mode `accept-edits`/`ask` explicitly via
      `session/set_mode`, exposed as a route setting.
5. **Tool narrowing + system prompt**: a managed profile `$VIBE_HOME/agents/dsh.toml`, written only when its hash
   changes, carrying `instructions` (DSH's `getCurrentSystemPrompt()`, so AGENTS.md/persona survive) and
   `enabled_tools = ["read_file", "grep", "web_search", "web_fetch", "todo"]` — no `write_file`/`edit`/`bash`, so every
   mutation must use `dsh_apply_patch` / `dsh_bash`. Selected with `session/set_config_option('agent', 'dsh')`.
   Setting `strictTools: true` additionally drops the read tools (pure bridged-agent mode, like Antigravity's empty cwd).
   This file is the only user-visible write; it is idempotent, documented in the account UI, and deleted with the
   account.
6. **Model/thinking**: `session/set_config_option` for model + thinking (same contract the route already declares).
7. **Usage**: `usage_update` `_meta.steps/promptTokens/completionTokens/cachedTokens` + `cost` → the route's usage
   accounting; no `export.json` needed (keep the headless route for accounts where ACP is unavailable).
8. **Fallback, not a second design**: if the ordering spike (chunk 1) shows Vibe emits `tool_call` only *after* the MCP
   call returns, the same code ends the step from the bridge socket instead of from the ACP update. Nothing else moves.

Rejected alternatives:

1. **Dynamic tools via `vibe-app-server`** — richer (`session/context/inject`, `review/hunks`), but a hidden, unstable
   surface (`_experimental_harness`, `EXPERIMENTAL_SERVER_METHODS`); ACP is the documented contract.
2. **Keep headless + MCP "inline"** — DSH's loop owns tool execution and approvals; a route cannot execute DSH tools
   mid-step, and the headless stream has no call-start event (`effect` lines are completed entries). This is why ACP
   (call start + permission request + diff content) wins for DSH.
3. **`vibe mcp add` / editing the user's `config.toml`** — mutates account config behind the user's back; `session/new`
   already accepts the server per session.

### 4.2 maocode (`plugins/agent-runtimes`)

Phase 1 (fits the existing runtime, no ACP client needed):

1. `protocol-vibe.ts` gains a session-scoped MCP injection: write `.vibe/config.toml` under the thread's **isolated
   workspace** containing `[[mcp_servers]] transport="stdio" command=<node> args=[<bridge>]`, and pass `--trust` so a
   project config is read. The bridge forwards `tools/call` over a socket to the Host, which runs `tools.call` with the
   turn's participant and returns the result **inline** (the CLI blocks; no step boundary exists in this runtime).
2. A managed agent profile with `enabled_tools` narrowed (no `write_file`/`edit`/`bash`) and `instructions`, selected
   with `--agent`; mutating work then goes through `fs.patch` / `shell.run` operations.
3. Bridge activity is journaled to the run (name, args hash, result size, `isError`) and emitted as
   `ToolCall`/`ToolResult` parts, so the thread shows host-tool calls too, not only the CLI's own effects.
4. Approvals: prove first whether a `tools.call` under a policy `Ask` can park the run while the CLI waits on the MCP
   response (chunk 4 test with a fake CLI). If not, run bridge calls under the run's full-access policy and record the
   gap.

Phase 2 (only if approvals/diffs must be live mid-turn): an ACP **client** runtime for Vibe, reusing the hand-written
schema in `plugins/acp/src/schema.ts` for the client direction and the mapping already implemented server-side
(`tool_call`→parts, `request_permission`→`runs.approve`/`runs.reject`). Same process/tool-bridge design as 4.1.

## 5. Chunks

Order: 1 → 2 → 3 for DSH; 4 for maocode (independent, can run in parallel); 5 optional.

### Chunk 1 — DSH spike: prove Vibe's ACP ordering with a fake CLI (no product code)

1. Scope: a test-only harness under `plugins/@dshfiles/ai-accounts/src/` that runs the **real** `vibe-acp` only in a
   manual script, and a **fake `vibe-acp`** (Node script, `acp-rpc` framing, same technique as `FAKE_AGY` in
   `antigravity-acp.test.ts:26-160`) for CI. The fake answers `initialize`, `session/new` (capturing `mcpServers`,
   spawning the bridge exactly as the real CLI would), then on `session/prompt` calls `tools/call` on the bridge and
   emits `tool_call`/`tool_call_update`/`request_permission`/`usage_update` in the order production Vibe uses.
2. Tests: (a) `session/new` carries the stdio server and Vibe publishes `dsh_<tool>`; (b) `tool_call` arrives **before**
   the held call is released; (c) `usage_update` decodes into the route's usage shape; (d) a permission request for a
   `dsh_*` tool is answered from the profile policy.
3. Manual script (documented, not CI): `vibe-acp` against an echo MCP server, printing the update order and the exact
   published tool names. This is the one piece of evidence the fake cannot give.
4. Exit: the fake test suite is green and the manual log shows `tool_call(status=pending)` before the bridge socket sees
   `tools/call`. If not, switch the step boundary to the socket (4.1 §8) before writing product code.

### Chunk 2 — DSH: `vibe-acp.ts` route + provider registration + switch

1. New `vibe-acp.ts` modeled on `antigravity-acp.ts` (process pool, socket MCP bridge, held calls, `toolcall_end`,
   usage, failures with recovery). Reuse `AcpRpc` and `CliBridge` unchanged.
2. `vibe-provider.ts` gains the second api (`api: 'vibe-acp'`) with the same model catalogue; `provider-routes.ts` +
   `account-config.ts` + `account-connection-options.tsx` expose a per-account `bridge: 'acp' | 'headless'` (default
   `headless` until chunk 3 lands, then `acp`), so existing accounts keep working day one.
3. Tests (vitest, fake binaries): one step with no tool call; one step with a tool call (bridge call, step ends
   `toolUse`, result released, prompt continues); two steps on one process (no transcript replay, single
   `session/new`); cancellation (process killed, held call answered as cancelled); a missing/failed CLI naming `vibe
   --setup` and the install hint; usage/cost from `usage_update`; a model/thinking switch.
4. Exit: `pnpm --dir plugins/@dshfiles/ai-accounts test` green; a scratch-DSH thread on the ACP route calls
   `dsh_apply_patch` and the edit lands in the workspace with a DSH diff card.

### Chunk 3 — DSH: managed `dsh` agent profile, approvals, settings, docs

1. Profile writer (hash-keyed, idempotent, removed with the account), `session/set_config_option('agent', 'dsh')`,
   `session/set_mode` from a new `vibe.acpApprovalPolicy` setting, permission answers for non-MCP tools from the same
   policy, `strictTools` mode.
2. Settings + UI: the switch and policy in the account detail; recovery copy: profile path, how to reset it, what
   happens when the account home is read-only (fall back to headless with one notice).
3. Docs/catalogue: `README.md`, `dshx.features.json` (`bridge` boundary, `deterministicFake`, new test files),
   `docs/screenshots` if the account panel changes; telemetry spans (`vibe describe`, `vibe prompt`) without homes,
   prompts or model lists.
4. Exit: `dshx features:check`/`build` pass; a scratch-DSH run edits through DSH tools with Vibe's own `write_file`
   absent from `tools/list`; restart-free reload verified per the `dsh-plugin-verify` skill.

### Chunk 4 — maocode: `mao mcp serve` bridge for the Vibe runtime

1. `plugins/agent-runtimes`: `protocol-vibe.ts`/`process.ts` get the workspace `.vibe/config.toml` + `--trust` + managed
   agent profile, the bridge script and socket forwarding into `tools.call`, and journaled ToolCall/ToolResult parts for
   bridged calls.
2. Tests (fake `vibe` + fake tool): the CLI's `tools/call` runs the maocode operation and returns its text; a refused
   call comes back as an MCP error with maocode's message; an `Ask` policy parks the run and `runs.approve` releases it
   **or** the gap is recorded; the run ends `failed` when the bridge dies, naming the recovery.
3. Exit: `pnpm --dir plugins/agent-runtimes test`; one real Vibe turn in a thread edits a file through `fs.patch`.

### Chunk 5 — optional: maocode ACP-client Vibe runtime

Only if chunk 4's approval behavior is unacceptable. Reuses the DSH design; adds an ACP client to maocode
(`plugins/acp/src/schema.ts` flipped) and keeps `vibe` as the protocol id.

## 6. Verification and evidence

1. Fakes first: every transport claim gets a deterministic fake binary test (`vibe-cli.test.ts` already runs a fake
   `vibe`; `antigravity-acp.test.ts` a fake `agy acp`).
2. One real run per app: ACP handshake + `tool_call` order + tool name shape, logged and kept as the manual artifact.
3. Scratch DSH (dshfiles): `dshx dev up` on a probe profile, drive one edit turn, screenshot the diff/approval card.
4. `Verified:` narrow commands (`pnpm --dir plugins/@dshfiles/ai-accounts test`, `pnpm --dir
   plugins/agent-runtimes test`, `dshx features:check`); `Unverified:` anything only the real Mistral login can show.

## 7. Risks / traps

1. **Ordering**: if Vibe publishes `tool_call` only after the MCP call returns, the step cannot end from the update —
   chunk 1 decides; the socket fallback is cheap.
2. **System prompt**: ACP has no per-prompt system message. The managed profile's `instructions` is the only faithful
   carrier; rewriting it per step is churn (hash + session-scoped rewrite). Never prepend the prompt to the user message
   silently (it changes how the model treats the user's words).
3. **Trust**: an untrusted cwd means Vibe skips project config/AGENTS.md; the route does not depend on it, but the UI
   should say so when `field_meta.workspace_trust` says `untrusted`.
4. **Vibe's own tools still exist**: never claim approvals cover them unless the profile narrows them (chunk 3) or DSH
   answers each `request_permission`.
5. **No credential copying**: ACP runs in the account's `VIBE_HOME`; a private copy of `.env`/login state is off limits
   (`docs/secret-references.md` rules).
6. **maocode headless has no step boundary**: the bridge must answer inline; a slow tool blocks the CLI (bound the wait
   and return an MCP error rather than hanging).
7. **`--trust` on a project config** is a maocode-only trick: it must never be added in a user's repo by DSH.
8. **Old Vibe**: `vibe-acp` exists from 3.x; a missing binary must degrade to the headless route with the install hint,
   not fail the account (`vibe --version` gate).

## 8. Open decisions (recommend, do not block)

1. Default bridge after rollout: `acp` (recommended, once chunk 2/3 are green) with the per-account switch kept.
2. `strictTools` default: off (Vibe keeps read/web tools; mutations bridged) — recommended.
3. Whether DSH should also advertise `fs/*`/`terminal` client capabilities: not needed while DSH tools are on MCP;
   skip (one bridge, one owner).
4. Whether maocode should later share one ACP client with dshfiles: no shared code between the two repos; duplicate the
   ~100-line framing, keep the wire mapping table identical.

## Lead decisions (2026-11-27)
1. Per-account `bridge: acp|headless` switch, default `headless` until chunk 3 passes, then flip the default to `acp`.
2. Keep Vibe's read-only builtins (read_file, grep, web); every mutating tool goes through DSH/maocode.
