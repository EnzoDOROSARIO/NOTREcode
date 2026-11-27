# @maocode/codemode

Code mode: instead of N separate tool calls, the model writes one short TypeScript program against a typed API of the operations it may call, and the program runs in a sandbox that calls back into the kernel. Every call is an ordinary operation call as the same participant, so guards, approvals, read receipts and usage attribution apply exactly as for a direct tool call. Off by default: an agent opts in per `toolMode`.

## Background

| Source                                                                                                                                                                                      | What it does                                                                                                                                                                                                                                                                                                                                                                   | What we took                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Cloudflare, "Code Mode"](https://blog.cloudflare.com/code-mode/) and the Agents SDK `@cloudflare/codemode` ([API](https://developers.cloudflare.com/agents/tools/codemode/api-reference/)) | Converts MCP/tool schemas to a TypeScript API; the model writes code that runs in a Worker isolate with no outbound network (`globalOutbound: null`) and reaches tools only through bindings. Results: `completed` / `paused` (approval) / `error`, with an execution log; an approved run resumes by **replay**: recorded calls return their result, the paused one executes. | The typed-API idea, one tool (`code.run`) plus on-demand types (`code.api`), the pause-on-approval and replay-journal design, "issue calls through the API only".                        |
| [Anthropic, "Code execution with MCP"](https://www.anthropic.com/engineering/code-execution-with-mcp)                                                                                       | Present tools as code (one file per tool, one directory per server); the model loads only what it needs, filters data in the sandbox and logs only what it wants the model to see; warns that this needs a real sandbox, resource limits and monitoring.                                                                                                                       | One namespace per operation prefix, "return only what you need" in the prompt, bounded logs/results, the honest cost of sandboxing.                                                      |
| opencode `packages/codemode` (`~/.references/opencode`)                                                                                                                                     | A pure interpreter for a JavaScript subset (no isolation needed because only implemented features run), Effect Schema tools, `tool.before/after` hooks, `maxToolCalls`, `maxOutputBytes`, `timeoutMs`, a `toolCalls` log in every result.                                                                                                                                      | The result shape (`ok`, `value`, `logs`, `truncated`, `calls`), the limits, errors as catchable values. We chose real JavaScript in a process instead of an interpreter (see decisions). |
| t3code (`~/.references/t3code`)                                                                                                                                                             | No code mode of its own; it drives OpenCode, which has one.                                                                                                                                                                                                                                                                                                                    | —                                                                                                                                                                                        |

## What it provides

| Export                                           | What                                                                                                                                                                   |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `codemodePlugin(settings?, { nodePath? })`       | Plugin `codemode@0.1.0`: defines and implements `code.run` and `code.api`. Setup needs `SqlClient` (replay journal), `ChildProcessSpawner` and `Path`.                 |
| `codemodeToolModePlugin(settings?)`              | Plugin `codemode-tool-mode`: the agent-loop integration, an `around` on `models.invoke` (band `outermost`, agent participants). Load it next to models and agent-loop. |
| `CodemodeSettings`, `ToolMode`, `CodemodeLimits` | Config Schemas: `{ toolMode?, agents?: { [agentId]: 'tools' \| 'codemode' \| 'both' }, limits?, wrapper?, journalRetentionMs? }`.                                      |
| `codeRun`, `codeApi`, `codemodeOperations`       | Operation contracts (also `@maocode/codemode/contracts`), with `CodeRunInput/Output`, `ProgramError`, `ProgramCall`, `CodeApiInput/Output`, `SandboxUnavailable`.      |
| `declarationsFor(operations)`                    | The TypeScript declarations of `api` for a set of operations (used by both operations and the prompt).                                                                 |
| `codemodePrompt(declarations)`                   | The system-prompt section the tool mode appends.                                                                                                                       |

### Operations

| Id         | Kind     | What                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code.run` | mutation | `{ code, timeoutMs? }` → `{ ok, value, error: { name, message, line, tag } \| null, logs, truncated, calls: [{ operationId, ok, replayed }] }`. Program failures (syntax, uncaught `OperationError`, `Timeout`, `OutputLimit`, `SandboxCrashed`) are results the model can read; `SandboxUnavailable` (node missing) is the typed error; a call that needs approval fails `code.run` with `ApprovalRequired`. |
| `code.api` | query    | `{ operations? }` → `{ declarations, operations, skipped }`: the `.d.ts` of the caller's API, so a prompt or a human can read it.                                                                                                                                                                                                                                                                             |

## Use

```ts
import { codemodePlugin, codemodeToolModePlugin } from '@maocode/codemode'

const settings = { agents: { coder: 'codemode' } } // others stay 'tools'
const plugins = [codemodePlugin(settings), codemodeToolModePlugin(settings)]

// agent-loop: give the agent code.run in its allowlist
agentLoopPlugin({
  agents: [{ id: 'coder', model: 'deepseek/deepseek-chat', tools: ['fs.read', 'fs.write', 'fs.edit', 'fs.glob', 'fs.grep', 'shell.run', 'code.run'] }],
})
```

The model then sees one tool, `code_run`, and a system-prompt section with the declarations of every other tool it was allowed:

```ts
declare namespace Operations {
  namespace fs {
    type ReadInput = { path: string; offset?: number; limit?: number }
    type ReadOutput = { path: string; content: string; startLine: number; endLine: number; totalLines: number; note: string | null }
    interface Api {
      /** Reads a text file as numbered lines … */
      read(input: ReadInput): Promise<ReadOutput>
    }
  }
}
declare const api: { readonly fs: Operations.fs.Api /* … */ }
```

and answers with a program body:

```ts
const files = await api.fs.glob({ pattern: 'orders/*.json' })
const reads = await Promise.all(files.paths.map(path => api.fs.read({ path })))
return reads.length
```

## Design decisions

1. **Typed API from operation schemas.** `declarationsFor` turns each operation's encoded input/output JSON Schema (`Schema.toJsonSchemaDocument`) into TypeScript: one namespace per id prefix (`fs.read` → `api.fs.read`), `$defs` as named aliases (recursion works), descriptions as JSDoc, non-identifier names quoted, reserved namespace names suffixed (`delete_`). Streams are skipped with a reason. A test compiles the output with tsrs and proves a misuse fails to compile.
2. **Real JavaScript in a separate process, not an interpreter.** opencode interprets a JS subset, which is safe by construction but means maintaining a language. We run the program in V8 with full JavaScript, isolated in layers: a fresh `node` process per program (`--permission` with read access to the runner file only, no writes, child processes, workers, addons or WASI; `--disallow-code-generation-from-strings`; `--max-old-space-size`; an empty environment), and inside it a fresh V8 context (`vm.createContext`, code generation off) holding only the JS built-ins plus `api`, `console` and `OperationError`, created from source inside the context. The only bridge is a string-only function: `{t:'call'}` lines on stdout, `{t:'reply'}` lines on stdin. TypeScript is stripped in the child (`stripTypeScriptTypes`), so untrusted source is never parsed by the host. `sandbox-runner.ts` is the repository's second `node:*` adapter (V8 contexts and type stripping have no Effect equivalent); nothing imports it, which a test checks.
3. **The parent is the boundary.** Every message from the child is decoded with Effect Schema; a call outside the program's allowlist is refused (`NotAllowed`), the call count is capped (`CallLimit`), bytes from the child are capped (`OutputLimit`, kill), the wall time is capped (`Timeout`, kill via the scope), and the process is killed when `code.run` ends or is interrupted. A forged message can only do what `api` can.
4. **Same participant, same guards.** Calls go through `kernel.invokeEncoded` under the caller's `CurrentInvocation`: an agent's program runs as `agent:<id>` with `onBehalfOf`, scope and pin inherited. For agent participants the API is the agent's tools (`agent.tools` with `catalog: true`: offered, loaded and its deferred catalog; `agents.get` → `tools[].available` with an older agent-loop), never code mode itself. Only the offered tools are declared in the prompt (and by `code.api` without `operations`): declaring the whole `full` catalog would be ~89k tokens ([plans/26](../../plans/26-tool-context.md)). When the agent defers tools the prompt says to find the rest with `api.tools.search`, read them with `api.tools.describe` and call `api.<namespace>.<name>`, like Cloudflare's search + execute and pi's `inlineBudget`.
5. **Approvals park like a tool call, and resume by replay.** A call that returns `ApprovalRequired` stops the program, writes a journal (completed calls + the asking call) keyed by participant, correlation id (the turn's run id) and source, and fails `code.run` with `ApprovalRequired` (`reason` names the inner operation). agent-loop parks the turn exactly as for a direct tool call. After `runs.approve` the turn re-runs `code.run` under a grant for `code.run`; the runner sees the grant, answers recorded calls from the journal (matched by operation and exact input, each once, so `Promise.all` order does not matter) and runs the pending call under its own grant for that exact input, as the agent. The journal is deleted when the program completes and pruned after `journalRetentionMs`.
6. **Results are data.** Program errors, timeouts and limits are `ok: false` results with a name, message and program line, so the model can fix its program; uncaught operation errors carry the operation's own tag and hint (`FileNotFound: … Use …`).
7. **Tool modes are a contribution, not an agent-loop change.** `codemodeToolModePlugin` rewrites the `models.invoke` request of agent participants: `tools` drops `code_run`/`code_api`, `codemode` keeps only `code_run` and appends the declarations of the other offered tools, `both` keeps everything and appends them. It is idempotent (a fallback re-entering `models.invoke` is not rewritten twice) and caches declarations per operation set and kernel generation. An agent without `code.run` in its allowlist is never changed.
8. **Off by default.** `toolMode` defaults to `tools`. Code mode spends a process per program and changes what the model sees; turn it on per agent after the evals (`evals/`) show it pays off for that model.

## Threat model

What the sandbox is for: running model-written code that is careless or prompt-injected, so it can do no more than the agent could do with direct tool calls.

Holds:

1. No file, process, worker, addon, WASI or inspector access from the child (Node permission model), even after a V8-context escape.
2. No module loading and no code generation: `import()` has no host callback in the context, static `import` is a syntax error inside the wrapper, `eval`/`Function` throw in both realms, so reaching a host-realm `Function` through `api.x.constructor` gives nothing to run.
3. No secrets: the child gets an empty environment; credentials stay `secret:` references resolved by the parent's operations.
4. Bounded resources: wall time, heap, call count, log/result/transfer bytes.
5. Every effect goes through the kernel as the caller, with guards and approvals.

Does not hold (be honest):

1. **Network.** Node 24's permission model has no network switch (`--allow-net` arrived in Node 25). Inside the context there is no `fetch`, socket or module loader, and the runner deletes `process`, `fetch`, `WebSocket` and friends from the host realm too, so reaching the network needs a V8-context escape that also finds a host object leading to a socket. `vm` is not a security boundary by Node's own documentation. For hostile code, set `wrapper` to an OS sandbox: `['sandbox-exec', '-p', '(version 1)(allow default)(deny network*)']` on macOS, `['unshare', '-rn']` (or bubblewrap) on Linux, or run maocode where the network is already denied.
2. CPU and memory of the host machine are shared: limits bound one program, not a flood of `code.run` calls (agent `maxSteps` bounds those).
3. Side effects of the inner operations are as safe as those operations: code mode makes many calls cheap, so an agent in `full-auto` can do more per step than before.
4. A program that interleaves an approval-needing call with concurrent calls may see those concurrent calls interrupted when it parks; they are re-run on resume if they had not completed.

## Tests

`pnpm exec vitest run plugins/codemode` (unit + system):

1. `sandbox.system.test.ts`: no `process`/`require`/`fetch`/`Buffer`/timers, `import()` and `eval`/`Function` blocked, the host `Function` reached through `api.x.constructor` blocked, `api` frozen; a static-import breakout is a `SyntaxError`; `while (true) {}` killed at the time limit; log and result caps; a program calling two operations through the typed API and catching a typed operation error; an uncaught error's tag; Ask → park (`ApprovalRequired` on `code.run`, earlier call ran once, asked call not run) → approved re-run replays the earlier call, runs the asked one as the agent → a completed program leaves no journal.
2. `declarations.system.test.ts`: the generated `.d.ts` for tools-core plus fixtures compiles with tsrs; a program passing a wrong field fails with `'file' does not exist in type 'ReadInput'`.
3. `agent-loop.system.test.ts`: an agent in `codemode` gets only `code_run` and the API of its allowlist in the prompt; its program parks on `fs.write` (approval mode `ask`), `runs.approve` resumes it, the reads come from the journal (`replayed: true`), the file is written and the model receives the value.
4. `tool-mode.test.ts`: `tools` hides code mode, `both` offers the tools plus `code_run` with the API, an agent without `code.run` is untouched.
5. `declarations.test.ts`: namespaces, unions, nulls, tuples, records, quoted keys, recursive `$ref`, reserved words, comment escaping; `code.api` filtering; the runner is never imported.
6. `wrapper.system.test.ts`: a `wrapper` prefix receives the real `node --permission … sandbox-runner` command line and the program still runs; a wrapper that cannot start fails with `SandboxUnavailable` and its recovery hint. Whether the OS sandbox denies the network is `pnpm run verify:periodic --only codemode/network-isolation` (macOS `sandbox-exec`).

## Open

1. **Default agent**: agent-loop's default allowlist gains `code.run` when this plugin is loaded; the tool mode (`tools` by default) still decides whether the model sees it.
2. **A cleaner seam**: an agent's program API now comes from `agent.tools` (always-loaded tools plus the deferred tools a search in the thread found), so a program can call what `tools.search` found. Tool modes still rewrite `models.invoke` requests, so `agent.context` shows the un-rewritten prompt.
3. **One approval per program run in agent-loop**: agent-loop asks once per tool call and reports "still not allowed after approval" if the re-run asks again. A program with two approval-needing calls gets the first approved, then the model sees that error and can run the program again (the journal replays both completed calls). A loop that re-asks within one tool call would need an agent-loop change. Proven by `test/agent-loop.system.test.ts` (plans/17 E4).
4. **Process per program** (~100–150 ms spawn on an M-series laptop). A warm pool would cut latency; it is not done because reusing a process weakens isolation between programs.
5. **Network isolation** needs an OS sandbox on Node 24 (see the threat model); on Node 25+ the runner should add `--permission` network denial when available.
6. **Logs on timeout** are lost (they live in the killed child); streaming them as they are written would keep them. Proven by `test/sandbox.system.test.ts` (plans/17 E3).
7. **Progressive disclosure**: the whole API goes into the prompt. For large registries a `search`/`describe` pair (Cloudflare) or per-namespace loading (Anthropic) would keep the prompt small.
8. **Code mode as MCP/CLI channel**: `code.run` is an ordinary operation, so whichever channel exposes operations exposes it; no per-channel work was done here.
