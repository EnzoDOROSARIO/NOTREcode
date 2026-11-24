# @maocode/cli

The `mao` command: operations, threads, durable runs, a chat turn on the native agent loop, the transport server, plugin
history and memory notes — one process, no daemon, every behavior through the kernel's operation registry.

It is a thin boundary. Commands parse argv with `effect/cli`, boot one of two runtime profiles, call operations through
`kernel.invoke` / `invokeEncoded` / `streamEncoded`, and render what comes back. No business logic lives here.

## Commands

| Command                                                           | What it does                                                                                                                                    |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `mao`                                                             | Prints a short `runtime.info` status block, then usage. `--help` renders the generated help.                                                    |
| `mao ops [--json]`                                                | Lists every operation contract the CLI can reach. Boots a bare kernel: no storage, no model provider, no tools.                                 |
| `mao op run <id> [json]`                                          | One encoded call through `kernel.invokeEncoded`; prints the encoded output as JSON.                                                             |
| `mao op watch <id> [json]`                                        | Follows a streaming operation with `kernel.streamEncoded`; one compact JSON element per line.                                                   |
| `mao threads list`                                                | Threads, most recently updated first.                                                                                                           |
| `mao threads new <title>`                                         | Creates a thread, prints its id and title.                                                                                                      |
| `mao threads show <id>`                                           | One thread plus its newest 50 messages.                                                                                                         |
| `mao chat <threadId\|new> "<text>"`                               | Posts the message and runs one agent turn, streaming text to stdout. `--agent`, `--model`, `--yes`, `--workspace`.                              |
| `mao runs list`                                                   | Runs with state, kind, thread and any pending approval.                                                                                         |
| `mao runs show <id>`                                              | One run as JSON: state, pending approval, input, output, pin, committed activities.                                                             |
| `mao runs approve <id>`                                           | Answers the pending approval and resumes the run (drives it in this process).                                                                   |
| `mao runs cancel <id>`                                            | Cancels a run (a parked run at once, a running one at its next boundary).                                                                       |
| `mao serve [--port]`                                              | Binds the transport (WebSocket + HTTP) and prints its URL and ws URL, then stays up. Needs `server.tokens`.                                     |
| `mao fleet enroll [--url]`                                        | Issues a short-lived coordinator token (through the running server's transport) and prints the `mao worker join` command for the other machine. |
| `mao fleet workers [--url]`                                       | Workers connected to the coordinator, with capabilities and cached blobs.                                                                       |
| `mao worker join <url> --token <t> [--id --slots --home --tools]` | Runs a fleet worker on this machine: outbound WebSocket, no port, no kernel, no storage.                                                        |
| `mao tests run <files…> [--remote] [--workspace --slots --url]`   | Plans a test run through the coordinator and prints the placement and every result as JSON.                                                     |
| `mao federation id`                                               | This installation's `did:key` and the URL peers reach it at; creates the key on first use.                                                      |
| `mao share <threadId> --with <did> [--ops send,list,watch]`       | Signs a capability and prints the invitation as JSON; hand it over out of band.                                                                 |
| `mao accept <invitation>`                                         | Verifies and stores an invitation, so this installation can call the shared thread.                                                             |
| `mao threads remote list`                                         | Resources another installation shared with a participant whose key lives here, with the current host.                                           |
| `mao plugins history`                                             | Every plugin version this installation tried to load, with status and reason.                                                                   |
| `mao plugins revert <id> [--restore-files]`                       | Serves a previous plugin version again, optionally restoring its files on disk.                                                                 |
| `mao memory note <text> [--scope --kind --tags]`                  | Saves a durable note (redacted before storage).                                                                                                 |
| `mao memory search <query> [--scope --limit]`                     | Ranked note search.                                                                                                                             |
| `mao workspaces list`                                             | Every thread's JJ workspace: thread, base revision and directory.                                                                               |
| `mao workspaces integrate <threadId>`                             | Rebases the thread's revisions onto its base, advances the base bookmark when clean, prints the result as JSON.                                 |

Exit code is 0 on success and 1 on a rendered failure or a CLI parse error. **stdout carries results** (JSON, thread
lines, streamed assistant text); **stderr carries diagnostics** (run lifecycle, tool calls, approval prompts, the final
run state), so `mao chat … | less` shows the answer alone.

`MAOCODE_PROJECT` overrides the project directory a command acts on (default: the working directory). Tests use it; it
is also handy for a shell alias.

## Profiles and laziness

Two profiles compose the runtime (`@maocode/runtime`) with the CLI's built-in entries:

1. **Core** (`src/runtime.ts`'s `withCoreRuntime`): `local()` with the runtime's built-in plugins only — threads, runs,
   usage, decisions, `runtime.info`. `threads`, `runs`, `plugins` and the bare `mao` status use it.
2. **Full** (`src/profile.ts` + `withCliRuntime`): core plus one lazy entry per capability — models (with provider
   plugins and the scripted provider), tools-core + approvals, instructions, memory, workspace-jj, agent-loop. `chat`,
   `op run/watch`, `serve`, `memory` and `workspaces` use it. `chat` turns every capability on explicitly: it is the
   command that benefits from the memory digest, the memory tools, per-thread JJ workspaces and
   `workspaces.integrate` in the default agent's allowlist. Capabilities a command does not list stay off by default; a
   `plugins.builtin.<id>.enabled` in config still turns one on, and unknown ids still fail.
3. **Registry only** (`mao ops`): `src/registry.ts` defines the operation contracts and no implementations, and
   `runOps` boots `makeKernel([contractsPlugin])` inside `Effect.scoped`. No SQLite, no model provider, no tools, no
   agent loop — the structural test asserts the built entry and the `ops` chunk do not contain the provider code.

**Plugin files.** One-shot commands load the installation's and project's `*.plugin.ts` files once (never watch), so a
plugin that replaces or decorates an operation serves `mao threads list` exactly as it serves `mao serve`. When no source
directory holds a plugin file (or `plugins.load` is `off`) the plugin host is never imported and the command keeps its
profile; when plugin files exist, the command boots every capability, because a plugin may extend any of them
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

`mao chat` creates or opens a thread, subscribes to `agent.events` (before starting the turn, so the first delta is not
lost), posts the message with `messages.send`, then calls `agent.run` with `wait: true`. Text deltas stream to stdout;
tool and approval notices go to stderr.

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

Apple M4 (10 cores), 24 GB, macOS 27.0.1, Node v24.11.1, bun 1.4.2, rolldown 1.3.3, effect 4.1.5. **The machine was
loaded** (load average ~17.5 on 10 cores, other agents running), so medians carry noise; compare variants within one
table. `hyperfine -N --warmup 5 --runs 20`, one warm installation home per run:

| Variant                                        | Command        |   Median |     Min | Peak RSS |
| ---------------------------------------------- | -------------- | -------: | ------: | -------: |
| `node dist/mao.mjs --help` (floor, no runtime) | `--help`       |  69.6 ms | 61.3 ms |  57.4 MB |
| `node dist/mao.mjs`                            | `ops`          |  83.8 ms | 73.0 ms |  62.6 MB |
| `node dist/mao.mjs`                            | `threads list` | 103.5 ms | 90.6 ms |  76.8 MB |
| `node dist/mao.mjs`                            | (bare status)  |  ~103 ms | 89.5 ms |  76.9 MB |
| `bun build --compile --bytecode --format=esm`  | `--help`       |  35.9 ms | 32.6 ms |  41.7 MB |
| `bun build --compile --bytecode --format=esm`  | `ops`          |  43.4 ms | 39.5 ms |  50.5 MB |
| `bun build --compile --bytecode --format=esm`  | `threads list` |  82.8 ms | 61.8 ms |  60.0 MB |
| `bun build --compile --minify` (no bytecode)   | `ops`          |  95.4 ms | 87.1 ms |  50.8 MB |

Against [the budgets](../../plans/03-harness.md#performance-budgets) (warm < 50 ms, idle RSS < 50 MB):

1. **Bun `--compile --bytecode` clears the warm budget** (`ops` 43.4 ms median, 39.5 ms min). It is the release
   artifact; plain `--compile` without bytecode is ~2× slower on the same command.
2. **Node does not**, and cannot on this machine: the empty-CLI floor is already ~70 ms (`--help`, no runtime boot), and
   the PoC measured the same ~60–76 ms for a Node bundle. `ops` adds ~14 ms over that floor (argv parse, kernel build,
   63-operation registry).
3. Peak RSS is **peak of a one-shot process**, not idle RSS of a long-running one; `ops` itself never opens SQLite.
4. A full-profile command (`chat`) boots storage, tools and the agent loop, so it is slower than the numbers above; it is
   an interactive command, not a hot path. `threads list` is the core profile (SQLite + migrations), not the registry.

## Tests

`pnpm exec vitest run apps/cli` (three times green in this build):

1. `test/cli.test.ts` (in-process, buffered output, temp home/project): `ops` lists the registry (including contracts
   from capabilities it does not load); malformed JSON and schema-invalid input fail with hints; well-formed input goes
   through `invokeEncoded`; local calls run as the configured `participant`; `threads new/list/show`, an unknown thread
   id; `memory note/search`; `op run` output.
2. `test/chat.test.ts`: a three-turn scripted session reads and edits a file in the temp workspace with `--yes` (the edit
   parks the run and is approved), streams the deltas; a second message on the same thread continues it; without `--yes`
   and without a terminal the parked approval fails with a recovery hint and the file is unchanged.
3. `test/cli.system.test.ts` (real processes): runs `apps/cli/build.ts`, asserts the bundle is chunked with the provider
   code outside the entry, then runs `node dist/mao.mjs ops --json` on a temp home and checks the output.
4. `test/workspace.system.test.ts` (real `jj`): composes threads, runs, workspace-jj, tools-core, the scripted provider
   and the agent loop on a temporary JJ repository. `threads.create` with `autoWorkspace` leaves a workspace beside the
   project; the turn writes inside it and not in the project root; the default agent lists `workspaces.integrate`. A
   second case drives `mao chat new … --workspace`, `mao workspaces list` and `mao workspaces integrate` in-process and
   checks the integrated repository.
5. `test/cli.test.ts` also covers the fleet/federation boundary: `ops` lists their contracts, commands against an
   installation without them fail with the enabling key, and on an installation with `federation.enabled`
   `federation id` / `share` / `accept` / `threads remote list` round-trip an invitation locally.

The tests drive the real `Command.runWith` effect with explicit argv, a `ConfigProvider` temp environment and the
buffered `Output` service — no mocks, no stdout scraping, no server.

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

## Open

1. **No `--participant` flag.** The installation's `participant` sets who commands run as; per-command impersonation (or
   an agent participant for scripted runs) needs a flag and a scope override.
2. **`mao ops` lists contracts, not the live registry**: hot plugins and config-enabled built-ins are not reflected.
   Listing the live set means booting the profile (slower, and it loads providers if configured). A `--live` flag could
   offer both.
3. **`serve --port` no longer reports which config was overridden**: it prints the bound address, not the file's
   `server.port` it replaced.
4. **`plugins history` needs `pluginLoad: 'once'`,** so it pays the plugin-host import; `watch` mode is left to `serve`.
5. **No pagination or filters on `threads list` / `runs list`** (the contracts support them; the flags do not yet).
6. **`chat` streams one turn and exits.** Steering (`agent.steer`), interrupting (`agent.interrupt`) and following a
   turn across processes are reachable through `op run` but not first-class commands.
7. **Chat’s prompt loop is sequential.** A single approval flow covers the common case; parallel tool approvals in one
   step ask in order, and a non-terminal run without `--yes` stops.
8. **No shell completion install or man page** beyond `--completions` (effect/cli generates the script).
9. **Bun support is verified by hand** (`ops`, `threads new/list` in the compiled binary); no CI job builds the binaries,
   and `--bytecode` is slower than plain compile on a fresh install (one-time macOS first-exec cost).
10. **`mao chat --agent <external>` waits 5 s after the turn.** The external runtimes publish no `agent.events`, so the
    wait for `TurnFinished` only ends at its safety timeout. Waiting on the run's lifecycle instead would remove it.
11. **Plugin load warnings are logged to stdout** (Effect's default logger), which mixes them into command results.
12. **Fleet/federation commands need a running `mao serve`.** `fleet enroll`, `fleet workers` and `tests run` are transport
    clients; there is no loopback shortcut that would boot a second coordinator or identity in the command process.

## Runtime / kernel changes wanted (not made)

1. **Operation contracts for `runs.drive` / `runs.body`** are not exported from `@maocode/runs`, so `mao ops` cannot list
   them (they are internal by design; a public `runsInternal` namespace or a `hidden` flag would make the choice
   explicit).
2. **A per-command participant override** (`--participant`, scope flags) so the same installation can act as another
   identity for one call; the config seam exists, the flag does not.
