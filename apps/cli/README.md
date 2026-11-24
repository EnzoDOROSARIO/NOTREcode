# @maocode/cli

The `mao` command: an interactive REPL, a headless `mao -p` that speaks Claude Code's `-p` contract, and one-shot
commands over operations, threads, durable runs, plugins, memory, workspaces, the transport server, fleet and
federation — one process, no daemon, every behavior through the kernel's operation registry.

It is a thin boundary. Commands parse argv with `effect/cli`, boot a runtime profile, call operations through
`kernel.invoke` / `invokeEncoded` / `streamEncoded`, and render what comes back. No business logic lives here.

## Entry points

| Invocation                                 | Behavior                                                                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `mao` on a terminal                        | The interactive REPL (plan 13 decision 1). `mao "<prompt>"` opens it with a first message.                                   |
| `mao` without a terminal                   | The generated help, exit 0. A stray word (`mao thraeds`) is `unknown_command` (2) with the nearest match.                    |
| `mao -p "<prompt>"` / `printf … \| mao -p` | One headless turn; `--output-format text\|json\|stream-json` ([Headless](#headless-mao--p)).                                 |
| `mao repl`                                 | The REPL even when stdin is a pipe (line mode); `--resume <thread>`, `--agent`, `--model`.                                   |
| `mao status`                               | The old bare-`mao` summary: profile, home, participant, project, database, plugins, approvals, trust, inbox counts, `MAO_*`. |
| `mao <group> <command>`                    | One-shot commands, below. `mao guide commands [group] [--json]` prints them all with what they call.                         |

Global flags, accepted before or after any command: `--json`, `-q/--quiet`, `--no-color` (also `NO_COLOR`,
`TERM=dumb`), `--help`, `--version`.

## Commands

| Command                                                                                            | Calls                                              | `--json` stdout                                    |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------- |
| `mao ops [list] [--kind query\|mutation\|stream\|subscription]`                                    | the contract registry (no runtime boot)            | `[{id, kind, description}]`                        |
| `mao ops describe <id>`                                                                            | registry + `Schema.toJsonSchemaDocument`           | `{id, kind, version, input, output, error, …}`     |
| `mao ops run <id> ['<json>' \| - \| --input …]`                                                    | `invokeEncoded`                                    | the encoded output                                 |
| `mao ops watch <id> ['<json>' \| -]`                                                               | `streamEncoded`                                    | JSONL elements                                     |
| `mao ops explain <id> ['<json>']`                                                                  | `operations.explain` (live profile)                | `PlanExplanation`                                  |
| `mao threads list [--limit --cursor --all]`                                                        | `threads.list`                                     | `{threads, next}`                                  |
| `mao threads new <title>` / `show [<id>]`                                                          | `threads.create` / `threads.get` + `messages.list` | `Thread` / `{thread, messages, next}`              |
| `mao threads rename <id> <title>` / `archive <id>` / `unarchive <id>`                              | `threads.rename/archive/unarchive`                 | `Thread`                                           |
| `mao threads search <q>` / `export [<id>]` / `import <file\|->` / `fork [<id>] [--at-seq]`         | `threads.search/export/import/fork`                | hits / export document / `Thread`                  |
| `mao threads remote list`                                                                          | `capabilities.list`                                | `HeldCapability[]`                                 |
| `mao chat <threadId\|new> "<text>" [--agent --model --yes --workspace]`                            | the turn operations                                | the settled `RunSummary`                           |
| `mao runs list [--state --kind --thread --limit]` / `show [<id>]` / `watch [<id>] [--after]`       | `runs.list` / `runs.get` / `runs.watch`            | `RunSummary[]` / `RunDetail` / JSONL               |
| `mao runs approve [<id>]` / `reject [<id>] [--reason]` / `cancel [<id>]`                           | `runs.approve/reject/cancel`                       | `{recorded, run}`                                  |
| `mao runs pause [<id>]` / `resume [<id>] [--re-pin]` / `retry [<id>] [--re-pin]` / `kinds`         | `runs.pause/resume/retry/kinds`                    | `{recorded, run}` / `RunSummary` / `RunKindInfo[]` |
| `mao agents list` / `agents show <id>`                                                             | `agents.list` / `agents.get`                       | `AgentInfo[]` / `AgentInfo`                        |
| `mao models list [--provider]`                                                                     | `models.list`                                      | `ModelInfo[]`                                      |
| `mao usage [report] [--by participant\|thread\|model] [--since 7d\|<date>]`                        | `usage.report`                                     | `{groups: UsageGroup[]}`                           |
| `mao decisions [--limit]`                                                                          | `decisions.recent`                                 | `{entries: DecisionEntry[]}`                       |
| `mao workspaces list` / `integrate [<thread>]` / `recipe [<thread>]`                               | `workspaces.list` / `.integrate` / `.recipe`       | as the operation                                   |
| `mao trust` [`--yes`] / `trust status` / `trust revoke`                                            | `trust.status` + `trust.grant` / `trust.revoke`    | `TrustReport`                                      |
| `mao checkpoints list [<thread>]` / `diff <id>` / `rewind <id> [--files] [--conversation] [--yes]` | `checkpoints.list/diff/rewind`                     | `Checkpoint[]` / diff / `RewindResult`             |
| `mao ps`, `mao processes list\|start <name> <cmd…>\|logs <name> [-f]\|stop\|restart`               | `processes.*` (`-f`: `processes.follow`)           | `Process[]` / `Process` / logs (JSONL with -f)     |
| `mao inbox [--all]` / `inbox read <id…> \| --all`                                                  | `inbox.list` / `inbox.markRead/markAllRead`        | `{items}` / `{marked}`                             |
| `mao code diagnostics <file…> [--timeout-ms]`                                                      | `code.diagnostics`                                 | `{diagnostics, checked, unchecked, truncated}`     |
| `mao plugins history` / `revert <id> [--restore-files]`                                            | `plugins.history` / `plugins.revert`               | as the operation                                   |
| `mao memory note <text> [--scope --kind --tags]` / `search <q>`                                    | `memory.note` / `memory.search`                    | `Note` / `NoteHit[]`                               |
| `mao serve [--port]`                                                                               | the runtime's server profile                       | (long-running)                                     |
| `mao fleet enroll\|workers [--url]`, `mao tests run <files…>`                                      | `fleet.*`, `tests.*` over the transport            | as the operation                                   |
| `mao worker join <url> --token <t>`                                                                | `@maocode/fleet` worker daemon                     | (daemon)                                           |
| `mao federation id`, `mao share <thread> --with <did>`, `mao accept <json>`                        | `installation.info`, `capabilities.*`              | as the operation                                   |
| `mao guide [chapter]`, `mao guide commands [group]`                                                | static chapters / the command table                | `{chapter, text}` / `CommandEntry[]`               |
| `mao completions bash\|zsh\|fish`                                                                  | script text                                        | —                                                  |

`mao op …` still works (`op` is an alias of `ops`). `[<id>]` arguments default to `$MAO_THREAD_ID` / `$MAO_RUN_ID`.

## The command table

`src/command-table.ts` is plain data: one entry per command with its path, summary, target (`operations: [...]`, a
documented `local` action, or `any-operation` for `ops run/watch`), the shape `--json` prints, and what its first
argument completes to. Four consumers read it, so they cannot disagree:

1. **`--help`**: every command's description is the table summary followed by `--json: <shape>` (BB's pattern).
2. **Shell completion**: `mao __complete` walks `effect/cli`'s own `CommandSpec` for subcommands and flags (choice values
   included) and the table for positional candidates: operation ids from the registry, thread and run ids from a live
   `threads.list` / `runs.list`, chapters, shells.
3. **The REPL**: `/help` lists the REPL's own commands plus every table command; `/<command …>` runs that entry.
4. **`mao guide commands [--json]`**: the table itself.

`test/contract.test.ts` checks the invariants: every table entry's operations are registered contracts (plugin-host's
`plugins.*` included), every parsed command is in the table (groups in `commandGroups`) and every table entry is
parsed, and every visible command's `--help` shows its JSON shape.

## JSON contract and exit codes

Plan 13 decision 2: with `--json`, success prints the **bare operation output** on stdout (streams print JSONL); a
failure prints one envelope on **stderr** and nothing on stdout:

```json
{ "schemaVersion": 1, "ok": false, "error": { "code": "not_found", "message": "…", "hint": "…" } }
```

Without `--json`, a failure is two stderr lines, `error: …` and `hint: …`. `--quiet` drops human success output only.
Headless `--output-format json|stream-json` also selects the envelope. `--json` and failures never prompt.

| Exit | Codes                                                                                           | Typical cause                                                                                                 |
| ---: | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
|    0 | —                                                                                               | success, `--help`, `--version`                                                                                |
|    1 | `operation_failed`, `config_invalid`, `server_unreachable`, `timeout`                           | an operation failed; a turn ended `failed`                                                                    |
|    2 | `unknown_command`, `unknown_option`, `missing_required`, `unexpected_argument`, `invalid_value` | argv parse errors (`effect/cli`'s `CliError`, intercepted in `runCli`), input that fails the operation schema |
|    4 | `not_found`                                                                                     | `*NotFound` operation errors, an unknown operation id, `-c` with no thread                                    |
|    5 | `not_applied`                                                                                   | `GenerationRejected` (a plugin change the kernel refused)                                                     |
|  130 | `cancelled`                                                                                     | Ctrl-C / SIGTERM; a headless turn that ended `cancelled`                                                      |

`src/errors.ts` owns the classification (`codeOfTag`: a `…NotFound` tag is 4) and the rendering; `runMain` in
`src/cli.ts` turns any failure into the rendered form and the exit code, and `main.ts` only sets `process.exitCode`.
A tagged error without a message is rendered from its tag and fields (`ThreadNotFound (thread nope)`), never as raw JSON.

## Headless: `mao -p`

`mao -p "<prompt>"`, or the prompt on stdin (`printf … | mao -p`, or `-p -`), runs one turn and exits. Thread: a new one
titled from the prompt, `-c/--continue` (the most recently updated thread of this project, via `threads.list
{project, limit: 1}`), or `-r/--resume <threadId>`. Also `--agent`, `--model`, `--workspace` (new thread only),
`--permission-mode ask|auto-edit|full-auto` (calls `approvals.setMode` for the thread first), `--yes`.

| `--output-format` | stdout                                                                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text` (default)  | the assistant text as it streams; tool, approval and run lines on stderr                                                                                                                                                        |
| `json`            | one `result` object (below), nothing else                                                                                                                                                                                       |
| `stream-json`     | JSONL: `system` (`subtype: "init"`, agent, model, cwd, attached files), then `step_start`, `delta`, `tool_call`, `tool_result`, `approval`, `compacted`, `step_finish`, `turn_finish`, `run` (lifecycle) … and a final `result` |

Every stream-json line carries `type`, `seq` (strictly increasing, assigned under one lock across the two sources:
`agent.events` and `runs.watch`), `at`, `session_id` (= `threadId`, Claude's name), `threadId` and `runId`.
`--include-partial-messages` adds `reasoning_delta` and the journal's `run_activity` lines. The `result` object is
Claude-shaped where the fields mean the same thing:

```json
{
  "type": "result",
  "subtype": "success",
  "is_error": false,
  "result": "<exactly the text-mode stdout>",
  "structured_output": {},
  "session_id": "…",
  "threadId": "…",
  "runId": "…",
  "state": "completed",
  "reason": null,
  "num_turns": 2,
  "duration_ms": 55,
  "usage": { "input_tokens": 24, "output_tokens": 8, "cached_tokens": 0 },
  "total_cost_usd": 0
}
```

`result` is built by the same transcript function that writes text mode, so the two are equal by construction (tested).
`num_turns` counts model steps; usage and cost come from `usage.report` grouped by the thread since the turn started.

**Approvals.** `--yes` approves every parked call; a terminal in text mode asks `y/n`; anything else (a pipe, `json`,
`stream-json`) exits 1 with both ways out (`--yes`, or `mao runs approve <runId>` from another shell) and the run stays
parked. **`--json-schema '<schema>'`** (inline JSON or a file path) appends an instruction to the message, then decodes
the final answer (the last step's text, a ` ```json ` fence stripped) with
`SchemaRepresentation.fromJsonSchemaDocument`; the value is `structured_output`, a mismatch exits 1 with the raw text
still in `result`. **`@path`** mentions attach the file's content as an extra text part (files up to 256 KiB).

**Ctrl-C** interrupts the main fiber. The turn's finalizer calls `agent.interrupt` and waits (bounded, 10 s) for the run
to reach a terminal state; the driver of the run (`runs.approve` drives a resumed run in this process) is forked
detached, so it reaches the step boundary where the interrupt cancels the run instead of dying mid-step. Exit 130, and
`mao runs show <id>` says `cancelled`. A second Ctrl-C exits at once.

## The REPL

Bare `mao` on a terminal (or `mao repl`). Type a message to run a turn; text streams as it arrives. A parked approval
prints a card (`⏸ approval needed: … /approve to run it, /reject [reason] to refuse`) and the run waits — answer it here
or from any shell.

| Input                          | Does                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `/new [title]`                 | a new thread now (with a title) or with the next message                                                               |
| `/threads`, `/switch <id>`     | `threads.list` for this project; open another thread and show its last messages                                        |
| `/model [id]`, `/agent [id]`   | `models.list` / `agents.list`, or use one for the next turns                                                           |
| `/approve`, `/reject [reason]` | answer the current run's approval and follow the resumed run in the foreground                                         |
| `/interrupt`                   | `agent.interrupt` on the current run (Ctrl-C during a turn does the same)                                              |
| `/compact`                     | `context.compact { force: true }`                                                                                      |
| `/rewind [checkpointId]`       | the thread's checkpoints; with an id, `checkpoints.rewind` of files + conversation, and the session moves to the fork  |
| `/status`, `/help`             | session state and `runtime.info`; every command                                                                        |
| `/exit`, `/quit`, Ctrl-D       | leave; a parked run is named with the `mao runs approve` line                                                          |
| `/<command …>`                 | any table command not marked `repl: false` (`/runs list`, `/ops describe threads.list`), run in the REPL's own runtime |
| `!<cmd>`                       | `shell.run` in the project as the human participant (humans are exempt from approval asks)                             |
| `@path` in a message           | attaches the file's content                                                                                            |

Table commands run through `runMain` with a `SharedRuntime` reference set, so `withCliRuntime` reuses the REPL's kernel:
a second boot in the same process would run `runs.recover` and could resume the REPL's own in-flight run.

On a terminal the REPL reads keys with Effect's `Terminal.readInput` (raw mode) into a small line editor
(`src/line-editor.ts`, a pure reducer: cursor movement, Ctrl-A/E/U/K/W, history with up/down, Tab completion of slash
commands). No TUI library: `Prompt.text` has no history or completion, but `readInput` gives every key, which is all a
line editor needs. The default terminal ends its key queue on Ctrl-C/Ctrl-D/Esc, so the REPL reopens the reader after a
quit key and only stops on real end of input. Ctrl-C clears a line; on an empty line it arms, and a second Ctrl-C
leaves. During a turn, Ctrl-C interrupts the turn and a second one leaves the REPL. On a pipe the REPL reads lines with
`Terminal.readLine` (line mode, used by the tests). Every entered line is appended to `$MAOCODE_HOME/history` (mode
600); the last 1000 are loaded at start. Closing the REPL loses nothing: threads and runs are durable, and
`mao repl --resume <thread>` or `mao -c -p` continues.

## Completions, guide, context variables

`mao completions bash|zsh|fish` prints a shim that calls `mao __complete -- <words…>` (the last word is the one being
completed) and offers its lines; `__complete` is dispatched before `effect/cli` parsing, never listed, and boots the
core profile only for thread/run ids (agent ids also boot the agent-loop capability). Install lines are in the script
header and in `mao guide completions`.

`mao guide [chapter]` explains concepts (overview, threads, runs, agents, models, workspaces, plugins, ops, config,
serve, fleet, federation, json, headless, repl, env, completions); `mao guide commands [group] [--json]` prints the
table.

**Context variables** (plan 13 §4.13). The CLI's `cli-context-env` plugin (loaded with the tools built-in) wraps every
`shell.run` with `export MAO_THREAD_ID=… MAO_RUN_ID=… MAO_PROJECT=… MAO_WORKSPACE=… MAO_HOME=… MAO_CLI=…;` from the
call's invocation scope, `RunScope`, `workspace.root` and the runtime config (values single-quoted). It is an `around`
contribution, not `prepare`: the kernel re-admits a prepared input, so a rewritten command would no longer match the
approval a person gave. Consumers: `threads show|export|fork`, `workspaces integrate` default to `$MAO_THREAD_ID`,
`runs show|approve|reject|cancel` to `$MAO_RUN_ID`; `MAO_PROJECT` is the project when `MAOCODE_PROJECT` is unset;
`mao status` prints the ones that are set. `MAO_CLI` is the binary, or `node <entry>` when run from a script.

## Profiles and laziness

Two profiles compose the runtime (`@maocode/runtime`) with the CLI's built-in entries:

1. **Core** (`src/runtime.ts`'s `withCoreRuntime`): `local()` with the runtime's built-in plugins only — threads, runs,
   usage, decisions, `runtime.info`. `threads`, `runs`, `plugins` and the bare `mao` status use it.
2. **Full** (`src/profile.ts` + `withCliRuntime`): core plus one entry per capability, in this order — models (with
   provider plugins and the scripted provider), tools-core + approvals, instructions, memory, workspace-jj,
   checkpoints, processes, code-intel, agent-loop. Checkpoints, processes and code-intel are `load` entries: their
   modules are imported only when the command turns them on, so `mao status` and `mao threads list` never evaluate
   them. `chat`, `-p`, the REPL, `op run/watch`, `serve` and `runs approve|reject|cancel|resume|retry` turn every capability on (one
   plugin set, so a parked turn resumes on the plan it pinned); the other commands list what they need (`ps`: tools +
   processes; `checkpoints`: tools + workspace + checkpoints; `code`: tools + code-intel; `agents`/`runs kinds`: agent-loop;
   `models`: the providers; `usage`/`decisions`: the core profile only). Capabilities a command does
   not list stay off by default; a `plugins.builtin.<id>.enabled` in config turns one on or off (checkpoints:
   `{ eachTurn? }`; processes: `{ requestTimeoutMs?, spawnTimeoutMs?, followPollMs? }`, supervisor under the runtime's
   home; code-intel: `CodeIntelSettings`, format-on-write and diagnostics on), and unknown ids still fail. The approval
   policy treats `processes.start/stop/restart` like `shell.run`; the default agent gains `code.diagnostics`,
   `code.symbols`, `processes.start/list/logs/stop` and `checkpoints.list` when their plugin is loaded.
3. **Registry only** (`mao ops`): `src/registry.ts` defines the operation contracts and no implementations, and
   `runOps` boots `makeKernel([contractsPlugin])` inside `Effect.scoped`. No SQLite, no model provider, no tools, no
   agent loop — the structural test asserts the built entry and the `ops` chunk do not contain the provider code.

**Plugin files.** One-shot commands load the installation's and (trusted) project's `*.plugin.ts` files once (never watch), so a
plugin that replaces or decorates an operation serves `mao threads list` exactly as it serves `mao serve`. When no source
directory holds a plugin file (or `plugins.load` is `off`) the plugin host is never imported and the command keeps its
profile; deciding this asks the trust store first, like the runtime, so an untrusted project's `.maocode/config.json` is
never read and its plugin directories never count. When plugin files exist, the command boots every capability, because a plugin may extend any of them
(`agent.run`, `models.invoke`…) and a missing target would reject the whole plugin set. `mao serve` honours
`plugins.load` (default `watch`): an edited plugin becomes a new generation without a restart. `mao runs approve|cancel`
boot every capability, so answering an agent turn from another shell resumes it on the plugins it pinned.

Each command is a dynamic `import()` from `src/cli.ts`, and `profile.ts` (the only module that imports provider modules)
is itself imported at run time by `withCliRuntime`. The rolldown bundle keeps those as separate chunks, so the laziness
survives bundling, not just source execution.

The project directory is threaded through `MAOCODE_PROJECT`; each boot provides one invocation — the installation's
configured `participant` (default `local`, human), scoped to the project, fresh correlation id — so provenance, memory
filing and approval-mode resolution see the same caller. Commands wait for the runtime's boot `runs.recover` before
starting work, so recovery can never resume a run this command just created.

**Remote commands.** `mao fleet enroll|workers` and `mao tests run` drive the coordinator that `mao serve` hosts: they read
`server.host`/`server.port` (or `--url`) and authenticate with the first `server.tokens` entry's secret, then call
`POST /invoke/<operation>` on the transport. Fleet and federation are installation settings (`fleet.enabled`,
`federation.enabled`); a command run against an installation without them fails with the key to set instead of starting a
private coordinator. `mao worker join` is the exception: it boots no runtime at all and only runs `@maocode/fleet`'s
worker daemon.

## Chat and approvals

`mao chat`, `mao -p` and the REPL share one turn driver (`src/turn.ts`): subscribe to `agent.events` (before starting the
turn, so the first delta is not lost), post the message with `messages.send`, call `agent.run` with `wait: false` (the
run id is known at once, so Ctrl-C can interrupt it), follow `runs.watch`, and answer parked approvals. Text deltas
stream to stdout; tool and approval notices go to stderr.

`mao chat new "<text>" --workspace` turns on the workspace plugin's `autoWorkspace` for the profile, so `threads.create`
provisions a real JJ workspace beside the project in the same call and prints its path on stderr. The turn's file and
shell tools then resolve inside that workspace (`workspace.root`), not the project. If provisioning fails, the thread is
archived and the command fails with the JJ reason and how to recover. The flag needs `new`: an existing thread's
workspace is created explicitly (`workspaces.create` through `mao op run`), never retroactively. `mao workspaces list`
shows thread → base → directory, and `mao workspaces integrate <threadId>` lands the thread's revisions on its base.

When the turn parks (`waitingApproval`), the command reads the run with `runs.get` and either:

1. asks `y/n` with `effect/cli`'s `Prompt.Confirm` on a terminal, then calls `runs.approve` / `runs.reject` (which drive
   the resumed run in this process), or
2. with `--yes`, approves every parked call without asking.

Without a terminal and without `--yes`, it fails with a hint (`--yes`, or `mao runs approve <id>` from another shell)
instead of hanging. `runs.watch` follows the run's lifecycle on stderr alongside the deltas.

Approval policy comes from `tools-core`'s `approvalsPlugin`, with its default mode read from the installation's
`approvals.mode` (a project file may tighten it). An agent cannot approve itself: `runs.approve` is guarded.

Use `--model` to pick a model (`anthropic/claude-sonnet-4-5`, `deepseek/deepseek-chat`, …) and `--agent` for a configured
agent. Model accounts come from `plugins.builtin.models.config.accounts` in `config.json` (each `apiKey` is a
`secret:ALIAS` reference; the values resolve from the environment at boot). Anthropic, OpenAI, DeepSeek and OpenRouter
are wired; any other account provider with a `baseUrl` gets an OpenAI-compatible client.

## Scripted model (tests and demos)

`MAOCODE_SCRIPTED_MODEL=/path/to/turns.json` registers `scriptedModels` — a real provider (same decoding, usage, cost and
spans as the HTTP ones) that replays a script instead of calling an API. When the script is set and no default model is
configured, the default agent uses `scripted/default`.

```json
[
  { "text": ["Reading."], "toolCalls": [{ "name": "fs_read", "params": { "path": "notes.txt" } }] },
  { "toolCalls": [{ "name": "fs_edit", "params": { "path": "notes.txt", "edits": [{ "old": "hello", "new": "goodbye" }] } }] },
  { "text": ["Done."], "usage": { "inputTokens": 10, "outputTokens": 2 } }
]
```

A turn's fields mirror `ScriptedTurn`: `reasoning`, `text`, `toolCalls` (`id`, `name`, `params`), `usage`, `fail`,
`failAfterParts`. A bare array or `{ "turns": [...] }` both work. The file is read only by commands that can call models,
so a broken script never affects `mao ops`.

## Build and packaging

`node apps/cli/build.ts` (or `pnpm exec node apps/cli/build.ts`) builds the following; `--out-dir <dir>` writes elsewhere
(the acceptance tests own their bundle while this package's system test rebuilds `dist/`), `--no-binaries` skips Bun:

1. `dist/mao.mjs` — a minified, tree-shaken rolldown ESM bundle for Node with code-split chunks (dynamic imports stay
   lazy). Its entry is ~70 KiB; capability code lives in `dist/chunks/`.
2. `dist/mao-bun` and `dist/mao-bun-bytecode` — when `bun` is on `PATH`, `bun build --compile --minify` and
   `bun build --compile --minify --bytecode --format=esm` from the same entry. The build does not fail when bun is
   unavailable (`nix run nixpkgs#bun -- node apps/cli/build.ts`); it prints that it skipped them. `--format=esm` is
   required: the bytecode variant defaults to CJS, which rejects the entry's top-level await.

The CLI detects a Bun runtime (`process.versions.bun`) and passes the `bun:sqlite` driver from
`@maocode/storage-sqlite/bun`, because Bun's `node:sqlite` refuses the option the Node driver always passes. The Node
bundle marks `bun:sqlite` external, so Node never imports it.

Run from sources with `node apps/cli/src/main.ts …` (Node 24 strips the types). Install the bundle as `mao` with a
one-line launcher, or copy the compiled binary.

## Startup measurements

Apple M4 (10 cores), 24 GB, macOS 27.0.1, Node v24.11.1, rolldown 1.3.3, effect 4.1.5, hyperfine (nixpkgs), `-N
--warmup 3 --runs 15`, one warm installation home. **The machine was loaded** (load average ~15 on 10 cores, other
agents building and testing); compare rows within one table. Before = the CLI at the start of this change, after = waves
0 and 1.

| Command (Node bundle `dist/mao.mjs`, `--no-binaries`) | Before median | After median | After min | After peak RSS |
| ----------------------------------------------------- | ------------: | -----------: | --------: | -------------: |
| `ops`                                                 |       87.6 ms |      95.4 ms |   85.4 ms |        70.0 MB |
| `--help`                                              |       74.0 ms |      76.1 ms |   69.3 ms |        61.2 MB |
| `ops describe threads.list --json`                    |             — |      99.6 ms |   86.1 ms |        69.1 MB |
| `guide`                                               |             — |      69.7 ms |   62.6 ms |        58.1 MB |
| `completions zsh`                                     |             — |      71.4 ms |   65.0 ms |        57.9 MB |
| `__complete -- ops describe th`                       |             — |      92.4 ms |   80.2 ms |        69.0 MB |
| `threads list` (core profile, SQLite)                 |      108.3 ms |     118.0 ms |  106.8 ms |        79.3 MB |
| `status` (core profile)                               |             — |     122.1 ms |  105.4 ms |        79.1 MB |
| `node apps/cli/src/main.ts ops` (sources, type strip) |     594.5 ms¹ |     587.8 ms |  510.9 ms |       178.7 MB |
| `node apps/cli/src/main.ts --help` (sources)          |     557.3 ms¹ |     521.3 ms |  446.0 ms |       158.8 MB |

¹ mean of a 15-run pass before the change (the source rows were not re-run with the old code). Before RSS: `ops` 64.4 MB,
`--help` 58.5 MB, `threads list` 77.9 MB. 30 runs per row, 5 warm-ups, load average 15.8–17 on 10 cores.

W1 wiring (sources, `node apps/cli/src/main.ts …`, hyperfine `-N --warmup 3 --runs 15`, Apple M4, load average 14.5–16.6
on 10 cores, so compare within the table; "before" for `ops` = the same tree with the four new contract modules taken
out of `registry.ts`, for `status`/`threads list` = the inbox built-in switched off in config):

| Command (sources)       | Before median | After median | After min | After peak RSS |
| ----------------------- | ------------: | -----------: | --------: | -------------: |
| `ops`                   |      578.8 ms |     575.1 ms |  518.0 ms |       178.7 MB |
| `completions zsh`       |             — |     521.0 ms |  464.3 ms |       159.9 MB |
| `--help`                |             — |     517.8 ms |  456.7 ms |       160.8 MB |
| `status` (inbox counts) |      769.2 ms |     761.2 ms |  715.6 ms |       235.6 MB |
| `threads list`          |      758.1 ms |     785.7 ms |  723.7 ms |       236.0 MB |

A resolve hook (`module.registerHooks`) logging which W1 modules load: `ops` loads the four `contracts.ts` only,
`completions zsh` none, `status` and `threads list` the inbox (its counts are part of `status`) and code-intel's
contracts (the config Schema), `ps` the processes plugin; none of them loads checkpoints, the processes supervisor
client (except `ps`) or the LSP client.

Reading it: `--help`, `guide` and `completions` stay at the ~70 ms Node floor (no runtime, no registry). `ops` costs
+8 ms and +5.6 MB: the registry grew from 79 to 85 contracts in the same window (threads search/export/import/fork,
`operations.explain`, `workspaces.status`) and `packages/runtime` gained modules other changes added, so the delta is
not all CLI code; the CLI's own additions on that path are the command table (data) and the `ops` module's runtime
import for `run`/`explain`. The completion script is a separate module (`completion-scripts.ts`), so `completions zsh`
does not load the registry. Bun bytecode binaries were not rebuilt for this change (`--no-binaries`).

Wave 2 (same sources, hyperfine `-N --warmup 2 --runs 8`, loaded machine, medians): `ops` 542.9 ms, `--help` 474.8 ms,
`completions zsh` 491.9 ms, `__complete -- threads sh` 515.3 ms — the same band as the W1 rows above, because every new
command (`agents`, `models`, `usage`, `decisions`) is another dynamic `import()` and the registry gained no contract. Only
`__complete agents show …` boots the agent-loop capability (agent ids come from its settings); thread/run completions keep
the core profile.

What keeps it lazy: `src/cli.ts` imports only `effect/cli`, the command table (plain data), `errors.ts`, `output.ts`
and `settings.ts`; every handler is a dynamic `import()` of its command module; `ops`/`describe`/`guide`/`completions`
never boot a runtime; `__complete` is dispatched before parsing; the headless, REPL, turn and line-editor modules are
only imported by `-p`, the REPL and `chat`. The bundle keeps them as separate chunks.

## Tests

`pnpm exec vitest run apps/cli` (in-process tests drive `runCli`/`runMain` with explicit argv, a `ConfigProvider` temp
environment, `Stdio.layerTest` for stdin, a scripted line-mode `Terminal` for the REPL and the buffered `Output`):

1. `test/contract.test.ts`: command-table invariants (operations registered, tree ⇄ table, `--help` shows the JSON
   shape); the envelope and exit codes (2 for `--bogus`/unknown command/missing argument/invalid input, 4 for unknown
   ids and `*NotFound`, exactly one envelope line on stderr, empty stdout); bare `--json` output; `--quiet`; bare `mao`
   without a terminal prints help; `ops describe` JSON Schema (`threads.create` input title, `threads.list` output
   items); `ops list --kind`; `ops run -`/`--input -` from stdin; `ops explain`; `guide`; `MAO_THREAD_ID` as the default
   thread and in `status`; `threads export | import -`, `fork`, `search`.
2. `test/completions.test.ts`: the three scripts call `mao __complete --`; candidates for subcommands, flags, choice
   values, operation ids, chapters, live thread ids (also for `--resume`).
3. `test/headless.test.ts` (scripted model): stream-json order `system → delta → tool_call → tool_result → result`,
   strictly increasing `seq`, usage totals; `json`'s `result` equals text-mode stdout; `-c`, `--resume`, `-c` with no
   thread (4); a parked approval without `--yes` exits 1 with both hints and leaves the file untouched; `--yes` and
   `--permission-mode full-auto` edit it; `--json-schema` success and mismatch; `@path` attachment; a turn's shell
   command sees `MAO_THREAD_ID`/`MAO_RUN_ID`.
4. `test/repl.test.ts`: `/new`, a message that parks, `/approve`, `/runs list`, `/exit` (file edited, run completed and
   visible from another invocation, history written); leaving with a parked run, then `mao runs approve` finishes it;
   `/agent`, `/model`, `!cmd`, `@path`, `/threads`, `/status`, `/ops describe`, an unknown slash command.
5. `test/line-editor.test.ts`: the editor reducer (editing, history, Ctrl-C/Ctrl-D, Tab completion, redraw sequence).
6. `test/headless.system.test.ts` (real processes from sources): `printf … | mao -p --output-format stream-json`; Ctrl-C
   after the approval resumed the run exits 130 and the run is `cancelled`; `mao repl` with piped stdin
   (`/new`, message, `/approve`, `/exit`) and `runs list --json` from another process; `bash -n`/`zsh -n` accept the
   completion scripts; `--bogus --json` exits 2 with the envelope on stderr.
7. `test/w1.test.ts` (scripted model): the full profile's built-in order and the default agent's new tools,
   `ops explain processes.start|stop` shows the approval guard, config switches capabilities off and `status` reports
   no inbox; `mao trust` on a project with a broken `.maocode/config.json` (untrusted: never read; no terminal: exit 1
   with `--yes`; `--yes` grants; trusted: the file's error names it; a fixed file is `changed`; revoke); `mao inbox`,
   `status` counts, `inbox read <id>`/`--all`, neither is exit 2; a `chat` turn records a checkpoint (`blobs`), its inbox
   row survives the command closing, `checkpoints diff` names the edit, `rewind` needs `--yes`, then restores the file
   and forks the thread; REPL `/rewind` lists and moves the session to the fork; `code diagnostics` on a file no server
   handles is unchecked, no path is exit 2.
8. `test/w1.system.test.ts` (a real supervisor, a real `jj`): `processes start`, `logs -f` ending on a process that
   exits, `ps`, idempotent start, `restart` (new pid), `stop`, an unknown name is exit 4; `workspaces recipe` previews
   slot, ports, environment and copied `.env` in a fresh JJ repository.
9. `test/w2.test.ts` (scripted model): `agents list/show` JSON and an unknown agent (4); `models list` with `--provider` and the scripted model; `usage` grouped by thread/model/participant, `--since` a duration and an ISO date (a future date is empty), a bad `--since` is exit 2, `usage report` equals `usage`; `decisions` empty in a fresh process and showing the `Ask` a REPL turn recorded in the same one; `runs list` filters (`--state` repeated, `--kind`, `--thread`, `--limit`) and `runs kinds`; `runs retry` replaying a failed turn to completion with a second script, `runs pause`/`resume` refusal and unknown ids; `runs watch` JSONL replay stopped on its first line and `--after` resuming past the cursor (builds an `Output` hook, interrupts on the first line); `threads rename/archive/unarchive` and `--all` including an archived thread.
10. Unchanged: `test/cli.test.ts`, `test/chat.test.ts`, `test/cli.system.test.ts` (bundle), `test/workspace.system.test.ts`.

## Design decisions

1. **The CLI owns argv, the kernel owns everything else.** Each command is a `Command` handler that boots a profile and
   calls operations. `op run`/`op watch` only parse argv JSON and let the kernel decode with the operation's schema and
   encode with its output schema; `WireError` is rendered with its hint in one place (`src/errors.ts`).
2. **Three profiles, chosen per command.** Capability plugins cost module evaluation and boot time; one-shot commands
   that do not need them (and the registry listing) never import them.
3. **Lazy by module, not by convention.** `src/cli.ts` holds only flags/arguments/descriptions; handlers `import()` their
   command module, which `import()`s the profile when it needs capabilities. The bundle keeps those as chunks, and the
   system test asserts the entry has no provider code.
4. **Output is a service.** `Output.write/line` (stdout) and `Output.status` (stderr) let the tests collect a transcript
   while the binary writes to the real streams, and keep machine-readable results apart from diagnostics.
5. **Approvals are the runs plugin's, not the CLI's.** The CLI prompts, then calls `runs.approve`/`runs.reject`; the run
   journal records the answer and the resumed turn runs in this process. `--yes` is the only way to bypass an ask.
6. **One invocation per boot, as the configured participant.** The installation's `participant` (default
   `{ "id": "local", "kind": "human" }`), scoped to the project, via the runtime's `withLocalParticipant`: provenance,
   memory `project`, and approval-mode defaults all follow it. Server calls keep their token-derived participant.
7. **`serve` is always the runtime's server profile.** `--port` passes `ProfileOptions.server`, so the runtime owns the
   transport, its token resolution and the exposure list (`clientOperations` / `exposureOf`); the CLI keeps no copy.
8. **Bun gets its own SQLite driver.** Detected at runtime, imported dynamically, bundled external so a Node artifact
   never evaluates `bun:sqlite`.
9. **`--workspace` configures the workspace built-in, it does not bypass it.** The flag reaches `cliRuntimeLayer` and
   becomes `workspaceJjPlugin({ autoWorkspace: { projectRoot } })`; `threads.create` then composes the two operations.
   The command verifies the workspace exists afterwards and fails with a hint if the built-in is disabled, instead of
   running a turn in the project root. `mao workspaces list|integrate` load tools-core alongside workspace-jj because
   the plugin contributes to `workspace.root`.
10. **Fleet and federation commands are transport clients, not local side doors.** The coordinator and the peer-facing
    HTTP app belong to `mao serve` (the runtime's server profile); a one-shot command connects to that process with the
    installation's own token, so there is exactly one coordinator, one identity and one key store per installation.
    `mao worker join` stays standalone: it parses flags, calls `@maocode/fleet`'s `joinWorker` with Node's platform layers
    and writes `joined`/`lease`/`command` lines to stderr for scripts and tests.
11. **One command table, read by everything** (wave 0). `effect/cli` stays the parser (adopt, not build): the table
    supplies descriptions and positional completion, `CommandSpec.resolve` supplies the parsed shape, and a test keeps
    the two equal. Commands that are not operations (`guide`, `completions`, `serve`, `worker join`, the registry
    listing) are `local` entries with the action written down.
12. **Settings are read from argv before parsing.** `--json`/`--quiet`/`--no-color` are declared as `effect/cli` global
    settings (accepted anywhere, listed in help) and also pre-scanned in `settingsFromArgs`, because a parse error must
    already know whether to print the envelope. The `CliSettings` reference carries them to every command.
13. **Parse errors are `CliFailure`s.** A custom `Presenter` writes help/version through `Output`; `runCli` maps
    `CliError.ShowHelp` without errors to success and with errors to `CliFailure` (`usageCodes`), so one renderer and
    one exit-code table serve both.
14. **One turn driver** (`src/turn.ts`) for `chat`, `-p` and the REPL: `agent.run { wait: false }` (run id known at
    once), `runs.watch` until the run rests, `decide` for approvals (`approve | reject | park`), `TurnFinished` to flush
    deltas, and a detached driver so an interrupt cancels the run at a boundary.
15. **stream-json is the wire form of `agent.events` + `runs.watch`**, not a new vocabulary: one line per event with
    the event's own fields, Claude's names only where the meaning is the same (`system`/`init`, `session_id`, `result`
    with `subtype`, `is_error`, `num_turns`, `usage`, `total_cost_usd`).
16. **The REPL renders operations, it owns no state** a second process could not see: the session is a thread id, an
    agent, a model and the last run id. Approvals park (they never block on a prompt), so `/approve` and
    `mao runs approve` are the same act.
17. **No new dependency.** The line editor is ~120 lines over `Terminal.readInput`; `--json-schema` uses
    `SchemaRepresentation.fromJsonSchemaDocument`; completion uses `CommandSpec`.

## Open

1. **No `--participant` flag.** The installation's `participant` sets who commands run as; per-command impersonation (or
   an agent participant for scripted runs) needs a flag and a scope override.
2. **`mao ops` lists contracts, not the live registry**: hot plugins and config-enabled built-ins are not reflected. A
   `--live` flag (boot the profile, list `kernel.operations`) is wave 3 in plan 13. `ops list --plugin` needs the same.
3. **`--dry-run` and `--timeout` are not wired** (plan 13 wave 0 lists them): the kernel has no non-executing mode, and a
   per-command timeout needs a resumable hint per command. `--format human|json|jsonl` is not added (`--json` covers it).
4. **`--input-format stream-json`, `--max-budget-usd`, `--fork-session`, `--no-session-persistence`** are not
   implemented (plan 13 §3.4 marks them `CANDIDATE`; `threads.fork` now exists, so `--fork-session` is the next cheap one).
5. **`--json-schema` is prompt-level, not model-level**: there is no structured-output contract in `models.invoke`, so
   the schema is an instruction and a decode, not constrained decoding.
6. **Raw-mode REPL keys are verified by the reducer test, not a pseudo-terminal**: the in-process and system REPL tests
   use line mode. A PTY harness (e.g. `script -q`) would cover Ctrl-C at the prompt and during a turn end to end.
7. **Ctrl-C bound**: if a run does not reach a terminal state within 10 s of `agent.interrupt` (a hung tool), the CLI
   exits 130 anyway and the run stays `running` until the next boot's `runs.recover`. Before the detached-driver change
   the system test hit this whenever the interrupt landed while `runs.approve` drove the run; after it, 2 failures in
   the first 3 runs under heavy load, then 0 in the next 14. The remaining cause is not established (a candidate: the
   interrupt cutting the scripted model call inside the approved driver).
8. **`MAO_URL` is not exported** (it needs the server profile's address in the tools plugin), and the context prefix is a
   shell `export` line, because `shell.run` has no environment seam (see below).
9. **`!cmd` runs as the human** through `shell.run` (exempt from asks), with the tool's output limits; it is not an
   interactive terminal (no stdin, no TTY).
10. **Plugin warnings, `serve --port`, `plugins history`, fleet commands needing a running server, Bun verified by hand**:
    unchanged from before (see git history of this README for the details).
11. **`mao chat` is kept** next to `mao -p`; it predates the headless mode and its tests pin its behavior. It could
    become an alias (`mao -p --resume <id>`).
12. **`mao ps` starts the process supervisor.** `processes.list` ensures the supervisor (a detached Node process under
    `<home>/processes`) on first use, so a read command leaves a daemon behind; `mao ops run processes.shutdown
    '{"confirm":true}'` stops it. An attach-only list belongs in the processes plugin.
13. **The bundle cannot start the supervisor.** Its entry is `plugins/processes/src/supervisor/daemon.ts`, spawned with
    Node; `dist/mao.mjs` would need `processesPlugin({ command })` pointing at a built daemon (processes Open 1). From
    sources it works.
14. **A trusted project with a broken `.maocode/config.json` blocks every command**, `mao trust revoke` included: the
    runtime reads the file at boot and the error names it, so the recovery is fixing the file (which then reads as
    `changed` until it is trusted again).
15. **No web inbox badge yet.** `inbox.*` is in the transport's `@default` exposure, so the web shell can add the badge
    and popover over `inbox.list`/`inbox.watch` without a server change.
16. **94 oxlint warnings** remain (mostly `no-conditional-empty-object-spread`, which the optional operation-input
    spreads follow; many pre-existing); 0 errors.
17. **`mao decisions` reads the current process's verdict ring.** The ring is in memory (`plugins/observability/src/decisions.ts`),
    so a one-shot `mao decisions` starts empty; verdicts are visible only where the calls ran (`mao serve`, or the REPL's
    `/decisions`). Persisting it or adding a `decisions.watch` is an observability-plugin change, not a CLI one.
18. **`mao models use <id>` is not added.** A model is chosen per turn (`--model`, `/model`); a persisted default is config
    (`plugins.builtin.agent-loop.config.defaultModel` or an agent's `model`), which `config set` (wave 3) will write.

## Runtime / kernel changes wanted (not made)

1. **Operation contracts for `runs.drive` / `runs.body`** are not exported from `@maocode/runs`, so `mao ops` cannot list
   them (they are internal by design; a public `runsInternal` namespace or a `hidden` flag would make the choice
   explicit).
2. **A per-command participant override** (`--participant`, scope flags) so the same installation can act as another
   identity for one call; the config seam exists, the flag does not.
3. **A `shell.run` environment seam** (tools-core): an `env` input field or a `ShellEnvironment` contribution, so
   context variables are set as environment, not as an `export` prefix wrapped around the command.
4. **A structured-output field on `models.invoke`** (JSON Schema → provider response format) so `--json-schema` can be
   enforced by the model, not only checked after the fact.
