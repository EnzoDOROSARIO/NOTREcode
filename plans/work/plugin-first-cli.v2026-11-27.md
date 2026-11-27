# plugin-first-cli: plugins contribute `mao` commands and TUI screens; the core CLI keeps only the bootstrap

Planner: p-plugin-first-cli, 2026-11-27. Base `main@origin` = `3f9fdcd4` (read in `agent-p-plugin-first-cli`, removed at
the end; nothing committed). Executors: `node tooling/agent-workspace/main.ts <name>` → `/Users/astahmer/dev/maocode-threads/agent-<name>`,
`jj new main@origin`, `pnpm install --offline --frozen-lockfile`. Read AGENTS.md + PRINCIPLES.md first. `node --run <script>`
(arguments after `--`), never `pnpm run`, in loops. Default test timeout 2 s; a runtime-booting test sets its own with a reason.
Related plans: `plugin-ui.md` (island API, landed as `packages/web-plugin` + `tooling/plugin-islands`), `cli-fast.md`
(lazy one-shot graph T5, thin client T4), `lazy-boot.md`, `cli-ops.md` (remote ratchet, render parity).

## 1. Goal

User, 2026-11-27, looking at `apps/cli/src/commands/`: "the CLI should also be plugin-first; it should be very lightweight
by default. And the TUI as well. Again: everything is a plugin/operation or composed of operations!" (AGENTS.md golden rules
1 and 3.)

Outcome: a plugin contributes `mao` commands and TUI screens through the same public API a third-party plugin uses (its
manifest plus a lazily imported module from its own package). `apps/cli` keeps argument parsing, help, the generated-command
table, the entry points (`-p`, REPL, `chat`, `tui`, `serve`, `server`), registry tools (`ops`, `tool`), plugin and pack
management, `setup`, `trust`, `lkg`/`upgrade` and completion. A disabled plugin costs nothing and its commands say how to
turn it on. A test fails when a hand-written command or TUI screen appears in core without an allowlist entry.

## 2. Evidence (measured on `3f9fdcd4`, Apple M4, Node 24.11.1, load 30–39 from other agents)

1. **Inventory source.** `apps/cli/src/command-table.ts` lists 133 entries (+24 REPL-only slash rows): 104 call operations,
   29 are local actions. 53 files in `apps/cli/src/commands/` (7.6 k lines), wired from `apps/cli/src/cli.ts` (2,903 lines,
   135 kB) by lazy `import('./commands/<x>.ts')` handlers; the tree itself (every `Command.make` + flags + descriptions) is
   built eagerly. `apps/cli/package.json` depends on ~50 workspace packages, mostly for these handlers' contracts.
2. **Generated vs hand-written.** Scratch home, default install: `mao ops exposed --refresh --json` → **299 generated
   commands, 48 exposed operations overridden by a hand-written command** (`activity`, `checkpoints rewind`, `config *` (8),
   `envelopes list`, `inbox`, `memory note`, `threads messages|send|new|show|import`, `onboarding.status`, `packs *` (4),
   `page *` (2), `plugins *` (10), `processes logs`, `review list|comment`, `status`, `secrets *` (3), `sessions enable`,
   `skills show`, `usage report`, `wake`, `workspaces create|recipe`). Another ~40 table operations are exposed only when
   their plugin is on (budgets, compute, relay, pairing, assist, fleet: grep `exposeTools` in their `plugin.ts`) or are
   `Internal` subscriptions (`runs.watch`, `messages.watch`, `processes.follow`, `agent.events`, `triggers.run`, `relay.serve`:
   `plugins/mcp/src/harness-exposures.ts:1180-1210`). Reproduce with the commands in §8.
3. **Existing seams to build on.** (a) `ToolExposure.cli` (`plugins/mcp/src/cli-naming.ts`: path, aliases, flags,
   positional, capabilities) and `render` (`plugins/mcp/src/render.ts`: `Text`, `Table`, `Formatter` = "rendering is another
   operation's job", run where the call ran, `apps/cli/src/exposed/call.ts:289-319`). (b) The per-project cached manifest
   (`apps/cli/src/exposed/manifest.ts`, format 7) with per-group planning (`exposed/load.ts:55-67`, `plan.ts:188-274`,
   clash policy incl. "a third-party plugin's commands stay under its own group"). (c) `UiContribution` +
   `contributeUi` (`packages/docklayout/src/contracts.ts:40-97`) with `Island { module }` sources resolved through a
   generated import table (`tooling/plugin-islands/main.ts` → `apps/web/src/web/plugin-islands.gen.ts`, from `./ui/*`
   package exports). (d) The plugin manifest (`packages/runtime/src/manifest.ts:109`, `maocode.plugin.json` or the
   `maocode` field of `package.json`, decoded by `plugins/plugin-manager/src/sources.ts:152-185`). (e) TUI screens are
   already declarative: `apps/tui/src/app/screens/spec.ts` (`ScreenSpec`: load op, rows, row actions, `when`), registered
   in a hand-kept list `screens/index.ts`.
4. **Parity harness exists.** `apps/cli/test/render-parity.test.ts` + `parity.ts` compare 257 recorded transcripts in
   `apps/cli/artifacts/render-parity/` (incl. `b7-budgets-*`, `budgets-list`, `budgets-override`), captured with
   `MAOCODE_RENDER_BASELINE=1` before a hand-written renderer is deleted; `remote-b*.test.ts` reuse it. TUI frames:
   `apps/tui/test/__screens__/flow-<screen>-*.txt` via `screen-<name>.test.ts` (`toMatchFileSnapshot`).
5. **Startup cost of the hand-written layer** (split bundle `node apps/cli/build.ts --no-binaries --no-web`, scratch home,
   `/usr/bin/time -l`, median of 5, V8 coverage for modules):

   | Command | Retired instr. (M) | Modules | Bytes loaded |
   | --- | ---: | ---: | ---: |
   | `--version` | 294 | 1 | 0.6 kB |
   | `--help` | 1,506 | 9 | 610 kB (`NodeServices` 341 kB, `start` 137 kB, effect/cli `Command` 88 kB) |
   | `threads list` | 2,084 | 61 | 1.71 MB |
   | `budgets` (plugin off) | 2,342 | 108 | 2.34 MB |

   The `start` chunk holds `cli.ts` + `command-table.ts` + exposed/obvious/errors/settings and loads on **every** command
   except `--version`. In `cli.ts`, the blocks this plan moves out span ≈1,490 of 2,903 lines (51 %); ~83 of 133 table rows
   leave. In-process (`apps/cli/bench/generated-table.ts`, 30 runs, load 36): tree build, hand-written only **6.5 ms**
   median (p90 39); with the 299 generated commands **37.8 ms** (p90 160): `mao --help` without a group builds the
   whole generated tree today (`load.ts:65-66`).

## 3. Inventory

### 3.1 CLI (133 table entries; full per-command table in Appendix A)

| Verdict | Count | Rule |
| --- | ---: | --- |
| **delete** | 29 | one exposed op, the hand-written part is only text: replace with the exposure's `render` (`Text`/`Table`), or a `Formatter` operation in the owning plugin when the text needs code; generated command keeps `--json`, `--remote`, completion |
| **move** | 54 | composes several ops, streams a subscription, prompts, reads local files/env/cwd, or runs a long-lived process: becomes a `cli` contribution in the owning plugin's package |
| **keep** | 50 | bootstrap: entries (`(root)`, `repl`, `chat`, `tui`, `serve`, `serve install`, `server *` ×6), help (`guide`, `completions`, `__complete`), registry tools (`ops *` ×7, `tool`), plugin/pack management (`plugins *` ×12, `packs *` ×4, `setup`), `trust` (gates plugin loading), `status` (runtime core), `secrets set` (hidden stdin, runtime-owned op), `lkg *` ×6 + `upgrade` (must run without a kernel) |

Delete + move by owner: config 9 · budgets 8 (5 of them reduce to delete after the pilot) · threads 7 · federation 5 · relay 5 ·
compute 5 · fleet 4 · assist 4 · reviews 3 · observability 3 · server-clients 3 · triggers 2 · agent-loop 2 · workspace-jj 2 ·
pairing 2 · processes 2 · inbox 2 · webmcp 2 · mcp 2 · runtime 2 · one each for runs, drafts, activity, skills, checkpoints,
portals, acp, memory, sessions.

### 3.2 TUI (`apps/tui`)

| Screen / part | Ops | Owner | Verdict | Why |
| --- | --- | --- | --- | --- |
| `accounts` | accounts.list, .login, .adopt | ai-accounts | move | screen spec + 2 actions |
| `budgets` | budgets.status, .resume | budgets | move | pilot with the CLI pilot |
| `checkpoints` | checkpoints.list, .diff, .rewind | checkpoints | move | |
| `health` | health.list, .dismiss | observability | move | |
| `portals` | portals.list, .ticket, .link, .extend, .close | portals | move | |
| `processes` | processes.list, .logs (poll), .start, .stop, .restart | processes | move | |
| `team` | team.list + team.feed | team | move | `when` already gates on `team.feed` |
| `usage` | usage.report | observability | move | |
| `workspaces` | workspaces.list, .status, .diff, .integrate, .remove | workspace-jj | move | |
| `plugins` | plugins.list, .info, .enable, .disable | plugin-manager | keep | plugin management stays core (symmetry with the CLI) |
| shell: sidebar, timeline, composer, palette, picker, slash, keys, op form/result | threads.*, messages.*, agent.*, tools.list, agents/models.list | — | keep | kernel-generic channel; palette already shows every exposed op |
| shell cards: approval, review, inbox overlay | runs.approve/reject, reviews.*, inbox.list | runs, reviews, inbox | keep (later) | candidates for a `tui.card:<type>` slot like the web's `timeline.card:*`; out of scope here (open question 5) |

TUI totals: **move 9, keep 1 screen + the shell, delete 0** (every screen has row actions or `open`, which the palette's
generic op result view does not offer).

## 4. Design

### 4.1 Contribution API (public, same for built-in and third-party plugins)

1. **Declaration is data in the plugin manifest** (`PluginManifest`, `packages/runtime/src/manifest.ts`), so help, typo
   guard, completion and dispatch never import plugin code (oclif's manifest idea, §6):
   ```jsonc
   // package.json "maocode" field or maocode.plugin.json
   "cli": [{ "path": ["budgets", "set"], "summary": "Define or change a budget.", "module": "./cli/budgets",
             "export": "set", "operations": ["budgets.get", "budgets.set"], "capabilities": ["budgets"],
             "json": "the stored budget", "replaces": ["budgets.set"], "whenOff": "enable" }],
   "tui": [{ "screen": "budgets", "title": "Budgets", "slash": "budgets", "module": "./tui/budgets",
             "operations": ["budgets.status", "budgets.resume"] }]
   ```
   `module` is a package export (`"./cli/*"`, `"./tui/*"` in `exports`). `operations` feeds help (`what it calls`), the
   remote ratchet and the boot planner; `capabilities` replaces today's in-code `withCaller(target, { capabilities })`
   profile so `exposed/narrow.ts` narrows contributed commands like generated ones. `whenOff: 'guide' | 'enable'`:
   a command of a disabled plugin is still listed (dormant) and either prints `budgets is off: mao plugins enable budgets`
   (golden rule 11) or, for `budgets set` today, enables it first.
2. **Module contract**, in a new public package `@maocode/cli-plugin` (`packages/cli-plugin`, like `@maocode/web-plugin`):
   `defineCliCommand({ args, flags, run })` where `flags`/`args` are an Effect `Schema.Struct` turned into effect/cli flags
   by the same `fieldsOf` the generator uses (one flag grammar, completions for free), and `run(input, ctx)` returns an
   `Effect` over `Caller` (invoke/stream, local or `--remote`), `Output` (`line`, `status`, `render` honouring `--json`),
   `Confirm`/`Prompt`, `CliFailure` helpers. Those services are **tags** in `@maocode/cli-plugin`; `apps/cli` provides them.
   Plugin modules never import `apps/cli` (no cycle) and never boot a runtime themselves.
3. **TUI screens**: `@maocode/cli-plugin/tui` exports `ScreenSpec`, `ScreenRow`, `ScreenSpecs.decode` (moved from
   `apps/tui/src/app/screens/spec.ts`, re-exported there). A plugin's `./tui/<screen>` default-exports a `ScreenSpec`.
4. **Resolution**: a generator (`tooling/plugin-surfaces`, modelled on `tooling/plugin-islands`) writes
   `apps/cli/src/contributed.gen.ts` and `apps/tui/src/app/screens.gen.ts` from every workspace plugin's manifest
   `cli`/`tui` entries: (a) a tiny **dispatch index** `{ word → [{ path, plugin }] }` loaded at startup, (b) the summaries,
   loaded only for help/typo/completion, (c) `{ module → () => import('<pkg>/cli/x') }` thunks, so Rolldown code-splits each
   plugin's command code. `--check` mode fails when stale (`node --run regen -- --only plugin-surfaces`).
   Installed/hot third-party plugins: plugin-manager already decodes their manifest; their `cli`/`tui` entries are written
   into the per-project command manifest (`exposed/manifest.ts`, format 8, new `contributed` list) at install/enable/refresh,
   and their module is imported from the plugin's install directory under the same trust gate that loads its `entry`.
5. **Dispatch** (`cli.ts`): first command word → core group | contributed (index) | generated (manifest) | prompt. Only the
   matched group's subtree is built: core subtree, or the contributed command's flags from its module, or the generated
   group (`load.ts` already plans by group). `mao --help` and the typo guard render from rows (core table + index
   summaries + cached manifest) without building any effect/cli tree.
6. **Planning rules unchanged** (`plan.ts:174-187`): a contributed command at an exposure's path overrides the generated
   one (`replaces` as today); third-party commands stay under their own group; clashes are dropped with `mao tool <id>`
   fallback; `mao ops exposed` lists contributed commands with their plugin.
7. **Delete path**: for a pure renderer, the plugin adds `render` to its `exposeTools` entry, or `render: { _tag:
   'Formatter', operation: '<plugin>.format' }` with the old renderer ported into that operation (TUI palette and web get
   the same text, rule 3). Recorded baseline first, then delete the hand-written command.

### 4.2 Fit with lazy one-shot graph, `--help` and the typo guard

1. `capabilities` moves from code into declaration data, so the boot planner (`manifest.ts:255` `bootOf`) and the
   narrowed runtime (`exposed/narrow.ts`) see every contributed command before it runs: the lazy one-shot graph (cli-fast
   T5, lazy-boot C/F) applies to contributed commands unchanged; no contributed command forces a full boot.
2. Help, typo guard and completion read the dispatch index + cached manifest only (no runtime, no writes, as today's
   `cachedForHelp`). A dormant command (plugin off) still matches the typo guard and answers with the enable hint instead
   of "unknown command". A stale manifest refreshes once only when the word is unknown to both core and index (today's
   `needsCurrent`).
3. The thin-client fast path (cli-fast T4) gets a smaller graph: the dispatcher can decide "generated read" or "contributed"
   from the index before importing the core tree.

### 4.3 Expected lightweight gain (estimates from §2.5; chunk C1 re-measures with `perf-2026-11-27.py`)

| What | Today | After (est.) |
| --- | --- | --- |
| `start` chunk, loaded by every command but `--version` | 137 kB | ~70–80 kB (−45 %: ~1.5 k lines of `cli.ts` + ~83 table rows leave; the index is ~2 kB) |
| `--help` retired instructions | 1,506 M | ~1,350–1,420 M (byte-proportional −6…−10 %) plus no full-tree build (37.8 ms median today under load) |
| `mao <contributed cmd>` | hand-written tree built for all 133 (6.5 ms) + handler chunk | that command's subtree + its plugin chunk; modules ±1 |
| `apps/cli` workspace deps | ~50 | ~15 (runtime, kernel, mcp, plugin-manager, sdk, transport, tui, config, …) |
| disabled plugin | its hand-written commands, flags and descriptions still parsed | 0 bytes besides one index row |

Unverified: the instruction numbers are estimates (bytes × measured cost); measure them in C1 (before/after `--help`,
`threads list`, `budgets`, warm + coverage modes). The Node boot floor (≈265 M, `cli-fast.md` §1) is untouched.

## 5. Chunks (ordered by value; disjoint files)

| Chunk | Executor | Owns (create/edit) | Depends |
| --- | --- | --- | --- |
| C1 API + budgets CLI pilot | Opus | NEW `packages/cli-plugin/**`; NEW `tooling/plugin-surfaces/**`; NEW `apps/cli/src/contributed.gen.ts`, `apps/cli/src/contributed.ts` (dispatch + service layer); EDIT `apps/cli/src/cli.ts` (dispatch in `runCli`/`makeCli` L2641-2886, delete budgets block L424-545 and its `builders` row L2595), `apps/cli/src/command-table.ts` (budgets rows L370-425 + group L78), `apps/cli/src/exposed/load.ts`, `apps/cli/src/exposed/plan.ts` (`handWritten` reads contributed paths), `apps/cli/src/obvious-command.ts`, `apps/cli/src/registry.ts` (budgets lines); `packages/runtime/src/manifest.ts` (`cli`/`tui` fields); MOVE `apps/cli/src/commands/budgets.ts` → `plugins/budgets/src/cli/budgets.ts` + `plugins/budgets/package.json` (exports, `maocode.cli`); `apps/cli/package.json` (drop `@maocode/budgets` if unused); bench row in `apps/cli/bench/perf-2026-11-27.md` | — |
| C2 core allowlist ratchet | Flash | NEW `apps/cli/test/core-commands.test.ts`, NEW `apps/tui/test/core-screens.test.ts` | none (run parallel to C1; C1 deletes `budgets.ts` from the list) |
| C3 TUI screen contributions + budgets/checkpoints screens | Flash | `packages/cli-plugin/src/tui.ts` (NEW, after C1), `apps/tui/src/app/screens/{index.ts,spec.ts}`, NEW `apps/tui/src/app/screens.gen.ts`, MOVE `screens/budgets.ts` → `plugins/budgets/src/tui/budgets.ts`, `screens/checkpoints.ts` → `plugins/checkpoints/src/tui/checkpoints.ts`, both plugins' `package.json`; `apps/tui/test/screen-{budgets,checkpoints}.test.ts` imports | C1 (package + generator) |
| C4 delete batch: whole-file pure renderers (9 entries) | Flash | exposure `render` entries in `plugins/mcp/src/harness-exposures.ts` (only the rows for the ops below) or the owning plugin's `exposeTools`; a `Formatter` op in `plugins/observability` if `decisions` needs one; delete `apps/cli/src/commands/{decisions,skills,memory,sessions,inbox,review}.ts` (envelopes in review.ts), their `cli.ts` blocks (decisions L411-424, skills L908-925, memory L1931-1953, sessions L1962-1979, inbox L1255-1289, review/envelopes L1290-1349) and table rows; `apps/cli/test/render-parity.test.ts` (cases) + new baselines | C2 (allowlist shrinks); record baselines on **unchanged** main first |
| C5… batches by plugin (one executor each, after C1) | Flash | each owns `plugins/<owner>/src/cli/**`, its `package.json`, its `cli.ts` block (line ranges in Appendix B) and table rows, its `apps/cli/src/commands/*.ts` | C1 |

Batches after C4 (value order): config (9) · threads + agent-loop (tail, steer, interrupt, digest, show) · relay/assist/pairing
(get-help, assist ×3, devices confirm, pair, join) · fleet/compute/tests/worker (10) · federation (identity, share) ·
streams (runs watch, drafts watch, activity, processes logs, logs, triggers run, wake) · transports (mcp serve, mcp add,
acp, page ×2) · server-clients (servers ×3) · workspaces + checkpoints rewind + portals attach + usage · remaining TUI
screens (accounts, health, portals, processes, team, usage, workspaces).

### C1 — contribution API + budgets pilot (Opus)

1. **Baseline first.** On unchanged main in your workspace: `pnpm exec vitest run apps/cli/test/budgets.test.ts
   apps/cli/test/remote-b7.test.ts apps/cli/test/render-parity.test.ts` → pass; keep the output. Measure before:
   `node apps/cli/build.ts --no-binaries --no-web --out-dir $scratch/before/dist`, then
   `python3 apps/cli/bench/perf-2026-11-27.py "$scratch" warm before` and `coverage` for `--help`, `threads list`, `budgets`.
2. `packages/cli-plugin`: `defineCliCommand`, service tags `Caller`, `Output`, `Confirm`, `CliFailure` constructors (move
   the pure parts of `apps/cli/src/{caller,output,confirm,errors}.ts` behind tags; `apps/cli` re-exports so the other 52
   command files compile unchanged). `sideEffects: false`, deps `effect`, `@maocode/kernel`, `@maocode/mcp` (schema-fields).
3. `PluginManifest` gains `cli` and `tui` (Schema, optional). Test in `packages/runtime/test/` (valid entry, unknown key,
   path under another plugin's group refused at plan time not decode time).
4. Generator `tooling/plugin-surfaces/{main,generate}.ts` + `regen` entry + a freshness test (copy plugin-islands').
5. Dispatcher `apps/cli/src/contributed.ts`: index lookup, dormant handling (`whenOff`), build the one subtree from the
   module's Schema flags, provide the services (local runtime via `withCaller`'s profile from `capabilities`, or `--remote`).
6. Move budgets: `plugins/budgets/src/cli/budgets.ts` exports `status|list|show|set|remove|override|resume` + bare
   `budgets`; declarations in `plugins/budgets/package.json`; remove the budgets block from `cli.ts`, rows from
   `command-table.ts`, the file from `apps/cli/src/commands/`.
7. **Parity**: the same three test files pass **byte-identical** (the recorded `b7-budgets-*`, `budgets-list`,
   `budgets-override`, `budgets-session.txt` untouched: `jj diff --stat apps/cli/artifacts` empty). `mao budgets --help`
   lists the same flags (diff the help text before/after; differences go to Lead decisions, not silently accepted).
8. Measure after (same script, same scratch, alternate before/after) and add one dated section to
   `apps/cli/bench/perf-2026-11-27.md` with both tables and the load average.

### C2 — allowlist ratchet (Flash)

1. `apps/cli/test/core-commands.test.ts`: `const core = { 'acp.ts': 'moves to plugins/acp (C5 transports)', …, 'tui.ts':
   'entry point' }` with a reason per file (keep: the §3.1 reason; move/delete: the chunk that removes it). Assert
   `readdir(apps/cli/src/commands)` equals the keys, and every non-generated `commandTable` path has a verdict row. Adding a
   file or a table path fails with "add a plugin `cli` contribution, or an allowlist row with the reason".
2. `apps/tui/test/core-screens.test.ts`: same for `apps/tui/src/app/screens/*.ts` (allow `index.ts`, `spec.ts`, `plugins.ts`
   plus the not-yet-moved ones with their chunk).
3. Prove it can fail: add an empty `apps/cli/src/commands/zz.ts` → red; remove → green. Removing a moved file forces
   deleting its row (the list is exact, like `remote-coverage.test.ts`).

### C3 — TUI screen contributions (Flash, after C1)

1. Move `ScreenSpec`/`ScreenRow`/`ScreenSpecs` to `@maocode/cli-plugin/tui`; `apps/tui/src/app/screens/spec.ts`
   re-exports. `screens/index.ts` = core screens (`plugins`) + `screens.gen.ts` thunks; screens load on first open (the
   palette lists rows from manifest data, so the list stays sync).
2. Move `budgets` and `checkpoints` screens into their plugins (`./tui/*` exports + `maocode.tui`).
3. Parity: `pnpm exec vitest run apps/tui/test/screen-budgets.test.ts apps/tui/test/screen-checkpoints.test.ts
   apps/tui/test/screens.test.ts` with `__screens__/flow-budgets-*.txt` and `flow-checkpoints-*.txt` unchanged.
4. Remote TUI (`--url`): a screen shows only while the connection exposes its `operations` (generalises today's
   `when`). Test: `apps/tui/test/remote.system.test.ts` keeps passing.

### C4 — delete batch (Flash)

1. On unchanged main: add the cases (`decisions`, `skills show`, `memory note`, `sessions enable`, `inbox`, `inbox read
   --all`, `review list`, `review comment`, `envelopes list`) to `render-parity.test.ts` and record with
   `MAOCODE_RENDER_BASELINE=1` (follow the file's existing naming). The other 15 deletes (`threads new|import|messages|send|remote list`,
   `secrets`, `secrets remove`, `config search|schema`, `devices list|revoke|self`, `relay status`, `federation id`, `accept`)
   share a file with moves, so their plugin batch does them the same way; budgets' 5 come after the pilot.
2. Add each exposure's `render` (Text/Table) or a `Formatter` op; drop the hand-written block, row and file.
3. Rerun with no env var: byte-identical. A row that cannot be expressed (e.g. `inbox read` choosing between two ops,
   `review list --all` mapping to `status`) moves to its plugin batch as a `cli` contribution instead; say so in the report.

## 6. Adopt / adapt / reject (adopt-from-reference)

| Item | Source | Verdict | Why | Where it lands |
| --- | --- | --- | --- | --- |
| Command manifest so help/dispatch never load command code | oclif `oclif.manifest.json` ([plugin loading](https://oclif.io/docs/plugin_loading/), [manifest](https://github.com/oclif/oclif/blob/main/docs/manifest.md)) | adapt | same problem (help without requiring every command file); ours is the plugin manifest + generated index + the existing per-project cache | §4.1.1, 4.1.4 |
| Installable command packages | oclif plugins | reject (as a separate concept) | plugin-manager already installs plugins; commands ride with them, no second package kind | — |
| `gh-<name>` executables found on disk | [gh extension](https://cli.github.com/manual/gh_extension) | reject | process per command, no Schema, no shared Caller/`--remote`/approvals; a parallel concept | — |
| `registerCommand(name, { description, handler, getArgumentCompletions })`, `registerFlag` | pi `~/.references/pi@f8149d1a` `packages/coding-agent/src/core/extensions/types.ts:1615-1621,1726`, `loader.ts:314-360` | adapt | handler-with-context shape and completion hook kept; imperative registration rejected: it needs the extension loaded to know its commands | §4.1.2 |
| Lazy handler table | opencode `~/.references/opencode@01328b65e` `packages/cli/src/index.ts:52-54` | adopt (already) | `cli.ts` imports handlers lazily; we extend it to the tree | §4.1.5 |
| TUI command with `palette`/`slash` flags, slot tree | opencode `packages/plugin/src/tui/context.ts:413-437, 186-230` | adapt | screens declare `slash` + palette row; slot tree deferred (open question 5) | §4.1.3, §3.2 |
| Plugin-owned commands scoped to plugin lifetime | DSH `@deepseek-ai/dsh-commands` README (`ctx.commands.register`), dshx `packages/dshx/src/effect/host-commands.ts:1-40` (`HostCommands.register` in a Scope) | adapt | dormant/enabled state follows the plugin; discovery stays static data, not a host-boot registration | §4.1.1 `whenOff` |
| Declaration in a `package.json` field | dshfiles `plugins/@dshfiles/*/package.json` `"dshx": { … }` (`534773f05fe`) | adopt | we already read `maocode` from `package.json` | §4.1.1 |
| Static subcommands in one binary | codex `~/.references/codex@06f334aa` (clap, `codex-rs`) | reject | not plugin-first; no third-party commands | — |
| Island table generator | maocode `tooling/plugin-islands`, `packages/web-plugin` | adopt | same pattern for `./cli/*`, `./tui/*` | §4.1.4 |

Unavailable/unchecked: Claude Code has no command source (binary); oclif/gh are web docs only (accessed 2026-11-27).

## 7. Traps

1. **Dormant commands.** A contributed command of a disabled plugin must stay in help/typo/completion with the enable hint;
   otherwise `mao budgets set` (which enables budgets today, `ensureBudgets`) regresses to "unknown command". Test it.
2. `cli.ts` and `command-table.ts` are shared by every batch: each executor deletes only its listed block/rows; the lead
   merges batches one at a time and reruns `render-parity`, `generated`, `completions`, `obvious:check`.
3. `exposed/plan.ts` `handWritten()` reads `commandTable`; contributed paths must be added there or generated commands
   reappear at the moved paths (`mao budgets list` would silently become the generated JSON form): parity catches it.
4. Manifest format bump 7 → 8 (contributed list): every cached manifest reads stale once; `help-no-boot.test.ts` must
   still show help never boots/writes.
5. REPL `/rewind` and the TUI share `rewind-lines.ts`; `inbox-lines.ts`, `message-text.ts`, `usage-lines.ts` are shared by
   REPL/turn renderers: move them with their owner and re-export, or keep them core until the last user moves.
6. `thin-import-graph.test.ts`, `narrow-boot*.test.ts`, `builtin-imports` and `no-node-imports` must stay green: plugin
   `./cli/*` modules are Effect-only, no `node:*` (use `FileSystem`, `ChildProcess`, `Terminal`).
7. Rolldown: `INEFFECTIVE_DYNAMIC_IMPORT` warnings already exist (`manifest.ts`, `observability`); a plugin `./cli/*`
   module statically imported anywhere in core is inlined into `start`. Check the chunk list in C1's measurement.
8. Single-file worker/TUI bundles use `codeSplitting: false` (perf doc §13): generated thunks must not pull plugin CLI
   modules into the worker bundle (they are only referenced from `apps/cli`).
9. `harness-exposures.ts` in the mcp plugin owns other plugins' exposures; C4 adds renders there only for ops whose
   exposure already lives there (do not move exposures in this plan: open question 4).
10. Knip/ratchet: removing ~50 deps from `apps/cli/package.json` lowers caps (`node tooling/knip/...`, `lint-ratchet
    --write`); never raise one.

## 8. Done criteria (per chunk, then once by the lead)

1. Focused: the chunk's parity tests pass byte-identical (`jj diff --stat apps/cli/artifacts apps/tui/test/__screens__`
   empty unless the chunk records new baselines on unchanged main first).
2. `pnpm exec vitest run apps/cli/test/{core-commands,generated,completions,help-no-boot,remote-coverage,obvious}.test.ts`.
3. `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check` (plugin-surfaces fresh).
4. C1: before/after table (warm + coverage, `--help`, `threads list`, `budgets`) appended to `perf-2026-11-27.md`.
5. Lead after merging: `node --run test` once, `node --run obvious:check`, `MAOCODE_SCREENSHOTS=1` recordings for one
   moved command and one moved screen via `verify-maocode`; plans/13-cli.md and VISION.md rows (lead).

Reproduce §2: scratch `HOME`/`MAOCODE_HOME`/`MAOCODE_PROJECT`, `MAOCODE_SHARED_SERVER=off`;
`node apps/cli/src/main.ts ops exposed --refresh --json` (generated/overridden); `node -e "import('./apps/cli/src/command-table.ts')…"`
(table); `node apps/cli/bench/generated-table.ts 30`; bundle + `/usr/bin/time -l node dist/mao.mjs <cmd>` (×5, median) and
`NODE_V8_COVERAGE` for modules/bytes.

## Appendix A — every CLI table entry

Verdict, owning plugin and reason per entry (ops per entry: `command-table.ts`; generated/overridden state: §2.2, §8).

| Command | Verdict | Owner | What the hand-written form adds / why |
| --- | --- | --- | --- |
| `mao (root)` | keep | agent-loop | entry: -p turn + REPL share the turn renderer |
| `mao repl` | keep | agent-loop | entry point |
| `mao tui` | keep | — | entry point |
| `mao status` | keep | runtime | reserved root; runtime.info is the runtime core, not a plugin |
| `mao ops` | keep | runtime | registry introspection over any op |
| `mao ops list` | keep | runtime | idem |
| `mao ops describe` | keep | runtime | idem |
| `mao ops run` | keep | runtime | generic any-op call |
| `mao ops watch` | keep | runtime | generic any-op stream |
| `mao ops explain` | keep | runtime | plan introspection |
| `mao ops exposed` | keep | mcp | generated-table report |
| `mao threads messages` | delete | threads | one op; renderer → Formatter op in threads |
| `mao threads send` | delete | threads | one op + render |
| `mao threads tail` | move | threads | stream (messages.watch) |
| `mao threads steer` | move | agent-loop | composes threads.get+runs.list+agent.steer |
| `mao threads interrupt` | move | agent-loop | composes 3 ops |
| `mao threads digest` | move | threads | composes 3 reads (or new threads.digest op → delete) |
| `mao threads new` | delete | threads | one op + render |
| `mao threads show` | move | threads | composes threads.get+messages.list |
| `mao threads import` | delete | threads | one op + render |
| `mao threads remote list` | delete | federation | one op + render |
| `mao chat` | keep | agent-loop | entry: interactive turn loop (REPL family) |
| `mao runs watch` | move | runs | stream |
| `mao drafts watch` | move | drafts | stream |
| `mao wake` | move | triggers | wake.me + local wait |
| `mao triggers run` | move | triggers | long-running subscription |
| `mao usage` | move | observability | --since duration parsing + render |
| `mao usage report` | move | observability | idem |
| `mao decisions` | delete | observability | one op; render spec |
| `mao activity` | move | activity | list + --follow stream + level filter |
| `mao budgets` | move | budgets | bare form = status, plugin-off guidance |
| `mao budgets status` | delete | budgets | one op; Formatter |
| `mao budgets list` | delete | budgets | one op; Formatter |
| `mao budgets show` | delete | budgets | one op; Formatter |
| `mao budgets set` | move | budgets | get+set merge, enables the plugin |
| `mao budgets remove` | delete | budgets | one op; Formatter |
| `mao budgets override` | delete | budgets | one op; Formatter |
| `mao budgets resume` | move | budgets | resume + runs.get read-back |
| `mao server run` | keep | — | shared-server daemon |
| `mao server status` | keep | — | daemon mgmt |
| `mao server stop` | keep | — | daemon mgmt |
| `mao server restart` | keep | — | daemon mgmt |
| `mao server reload` | keep | — | daemon mgmt |
| `mao server unload` | keep | — | daemon mgmt |
| `mao serve` | keep | — | mao serve entry |
| `mao serve install` | keep | — | service unit for mao serve |
| `mao plugins revert` | keep | plugin-manager | plugin management (user: core) |
| `mao plugins list` | keep | plugin-manager | idem |
| `mao plugins info` | keep | plugin-manager | idem |
| `mao plugins permissions` | keep | plugin-manager | idem |
| `mao plugins install` | keep | plugin-manager | idem |
| `mao plugins add` | keep | plugin-manager | idem |
| `mao plugins update` | keep | plugin-manager | idem |
| `mao plugins remove` | keep | plugin-manager | idem |
| `mao plugins enable` | keep | plugin-manager | idem |
| `mao plugins disable` | keep | plugin-manager | idem |
| `mao plugins configure` | keep | plugin-manager | idem |
| `mao plugins onboarding` | keep | plugin-manager | idem |
| `mao packs preview` | keep | plugin-manager | pack management |
| `mao packs install` | keep | plugin-manager | idem |
| `mao packs update` | keep | plugin-manager | idem |
| `mao packs export` | keep | plugin-manager | idem |
| `mao skills show` | delete | skills | one op; render spec |
| `mao setup` | keep | plugin-manager | guided onboarding, runs before any plugin |
| `mao workspaces create` | move | workspace-jj | fills project path from cwd |
| `mao workspaces recipe` | move | workspace-jj | fills project + MAO_THREAD_ID |
| `mao trust` | keep | runtime | trust gates plugin loading itself |
| `mao secrets` | delete | runtime | one op; render spec |
| `mao servers add` | move | server-clients | pairing-code redeem + secret store |
| `mao servers list` | move | server-clients | local config read |
| `mao servers remove` | move | server-clients | local config + secret |
| `mao secrets set` | keep | runtime | hidden stdin value; op owned by runtime core |
| `mao secrets remove` | delete | runtime | one op; render spec |
| `mao checkpoints rewind` | move | checkpoints | custom confirm text, shared REPL lines |
| `mao review list` | delete | reviews | one op; --all → status default |
| `mao review comment` | delete | reviews | file:line split → cli.positional/op input |
| `mao envelopes list` | delete | reviews | one op; render spec |
| `mao portals attach` | move | portals | local port forward, long-running |
| `mao processes logs` | move | processes | logs + --follow stream |
| `mao logs` | move | processes | server log files + follow |
| `mao inbox` | delete | inbox | one op; render spec |
| `mao inbox read` | delete | inbox | two exposed ops: alias each (mark-read / mark-all-read) |
| `mao page tools` | move | webmcp | launches a local browser over CDP |
| `mao page call` | move | webmcp | idem |
| `mao tool` | keep | mcp | generic any-op call |
| `mao mcp serve` | move | mcp | stdio MCP transport entry |
| `mao mcp add` | move | mcp | builds ServerConfig from flags |
| `mao acp` | move | acp | stdio ACP transport entry |
| `mao memory note` | delete | memory | one op; render spec |
| `mao fleet enroll` | move | fleet | --url server call |
| `mao fleet workers` | move | fleet | idem |
| `mao compute providers` | move | compute | --url server, plugin probe |
| `mao compute provision` | move | compute | idem |
| `mao compute list` | move | compute | idem |
| `mao compute show` | move | compute | idem |
| `mao compute release` | move | compute | idem |
| `mao worker join` | move | fleet | fleet worker daemon (no kernel) |
| `mao tests run` | move | fleet | tests.plan + tests.run over --url |
| `mao identity` | move | federation | composes runtime.info + installation.info |
| `mao sessions enable` | delete | sessions | one op + hint status line |
| `mao federation id` | delete | federation | one op; render spec |
| `mao share` | move | federation | composes installation.info + capabilities.grant |
| `mao accept` | delete | federation | one op; render spec |
| `mao pair` | move | pairing | offer + wait |
| `mao join` | move | pairing | accept + method choice |
| `mao get-help` | move | assist | interactive session over relay+pairing (9 ops) |
| `mao assist` | move | assist | devices.pair + relay.serve |
| `mao assist list` | move | assist | local |
| `mao assist mcp` | move | assist | stdio MCP for a helper |
| `mao devices list` | delete | relay | one op; render spec |
| `mao devices confirm` | move | relay | asks to compare a code |
| `mao devices revoke` | delete | relay | one op; destructive opt-in |
| `mao devices self` | delete | relay | one op; render spec |
| `mao relay status` | delete | relay | one op; render spec |
| `mao config get` | move | config | source labels, restart line |
| `mao config set` | move | config | value parsing + restart line |
| `mao config unset` | move | config | restart line |
| `mao config diff` | move | config | deprecation lines |
| `mao config search` | delete | config | one op; render spec |
| `mao config schema` | delete | config | one op; render spec |
| `mao config export` | move | config | writes a file |
| `mao config import` | move | config | reads a file, preview |
| `mao config edit` | move | config | $EDITOR on a local file |
| `mao guide` | keep | — | help |
| `mao completions` | keep | — | help |
| `mao lkg status` | keep | — | works without a kernel (boot-failure recovery) |
| `mao lkg list` | keep | — | idem |
| `mao lkg promote` | keep | — | idem |
| `mao lkg rollback` | keep | — | idem |
| `mao lkg install-shim` | keep | — | idem |
| `mao lkg config` | keep | — | idem |
| `mao upgrade` | keep | — | self-update |
| `mao __complete` | keep | — | completion protocol |

## Appendix B — top-level definitions in `apps/cli/src/cli.ts` at `3f9fdcd4` (block ranges for batch ownership)

`runServerCommands` L18-20, `run` L21-26, `described` L27-32, `memoryScopes` L33-33, `memoryKinds` L34-34, `operationKinds` L35-35, `outputFormats` L36-36, `permissionModes` L37-37, `shells` L38-40, `assistScopes` L41-42, `wakeSources` L43-44, `usageGroupBys` L45-47, `jsonSetting` L48-53, `quietSetting` L54-56, `noColorSetting` L57-59, `verboseSetting` L60-66, `safeSetting` L67-74, `operationInput` L75-80, `inputOf` L81-87, `opsRun` L88-95, `opsWatch` L96-103, `opsExplain` L104-110, `kindFlag` L111-112, `ops` L113-154, `threadArgument` L155-159, `messageOrders` L160-160, `messageTextArgument` L161-162, `threads` L163-305, `agentFlag` L306-306, `modelFlag` L307-309, `yesFlag` L310-310, `workspaceFlag` L311-312, `chat` L313-344, `runs` L345-364, `drafts` L365-384, `usageFlags` L385-392, `usageReport` L393-404, `usage` L405-410, `decisions` L411-424, `budgetScopes` L425-425, `budgetMetrics` L426-426, `budgetWindows` L427-427, `budgetsModule` L428-428, `budgetArgument` L429-429, `budgetSubject` L430-432, `budgetStatusFlags` L433-437, `budgetsStatusCommand` L438-446, `budgets` L447-547, `serveInstall` L548-582, `serve` L583-604, `serverRun` L605-612, `serverYesFlag` L613-613, `serverNowFlag` L614-617, `serverProjectArgument` L618-619, `serverStatus` L620-621, `serverStop` L622-625, `serverRestart` L626-627, `serverReload` L628-631, `serverUnload` L632-640, `server` L641-646, `pluginIdArgument` L647-647, `projectScopeFlag` L648-651, `sourceArgument` L652-654, `subpathFlag` L655-656, `pluginsModule` L657-659, `grantFlags` L660-667, `pluginManagerCommands` L668-779, `plugins` L780-803, `packsModule` L804-804, `optionalList` L805-805, `packArgument` L806-810, `marketplacePluginFlag` L811-811, `packSubpathFlag` L812-812, `packGrantFlag` L813-819, `packs` L820-907, `skillsModule` L908-909, `skills` L910-925, `setup` L926-952, `workspaces` L953-986, `yesTrustFlag` L987-988, `trust` L989-996, `secretAliasArgument` L997-1001, `secretVerbs` L1002-1045, `secrets` L1046-1058, `servers` L1059-1105, `checkpointArgument` L1106-1107, `checkpoints` L1108-1138, `portalLink` L1139-1142, `portals` L1143-1161, `repeated` L1162-1163, `activityCommand` L1164-1198, `logs` L1199-1227, `processName` L1228-1229, `processes` L1230-1254, `inbox` L1255-1286, `reviewStatuses` L1287-1287, `reviewArgument` L1288-1289, `review` L1290-1329, `envelopes` L1330-1349, `pair` L1350-1397, `joinCommand` L1398-1427, `getHelpCommand` L1428-1483, `assistCommand` L1484-1539, `devices` L1540-1596, `relay` L1597-1609, `mcp` L1610-1657, `acp` L1658-1670, `devtoolsFlag` L1671-1673, `launchFlag` L1674-1676, `pageMatchFlag` L1677-1680, `page` L1681-1708, `tool` L1709-1724, `serverUrlFlag` L1725-1728, `fleet` L1729-1747, `commaList` L1748-1754, `machineStates` L1755-1755, `computeModule` L1756-1756, `machineArgument` L1757-1758, `compute` L1759-1822, `worker` L1823-1860, `tests` L1861-1889, `federation` L1890-1902, `share` L1903-1917, `accept` L1918-1930, `memory` L1931-1952, `identity` L1953-1960, `sessionSourceIds` L1961-1961, `sessionsModule` L1962-1963, `sessions` L1964-1979, `lkgModule` L1980-1981, `upgradeModule` L1982-1983, `upgrade` L1984-2010, `lkg` L2011-2062, `configScopes` L2063-2064, `configWhere` L2065-2073, `configPluginFlag` L2074-2075, `whereFrom` L2076-2080, `settingKey` L2081-2082, `configCommand` L2083-2238, `status` L2239-2245, `guide` L2246-2258, `completions` L2259-2265, `tuiColors` L2266-2272, `tuiCommand` L2273-2290, `tui` L2291-2313, `normalizeBareResume` L2314-2328, `bareResume` L2329-2331, `resumeThreadId` L2332-2339, `replCommand` L2340-2365, `repl` L2366-2392, `root` L2393-2425, `visibleNames` L2426-2428, `unknownCommand` L2429-2438, `defaultInterface` L2439-2445, `rootHandler` L2446-2504, `wake` L2505-2547, `triggers` L2548-2561, `builders` L2562-2620, `handWrittenNames` L2621-2627, `rootWord` L2628-2640, `makeCli` L2641-2656, `cliTree` L2657-2658, `usageCodeOf` L2659-2679, `globalFlags` L2680-2682, `globalFlagSuggestion` L2683-2689, `fromParseError` L2690-2712, `presenterFor` L2713-2728, `typedCommandWords` L2729-2738, `bareCommand` L2739-2746, `handWrittenPaths` L2747-2753, `generatedPathsOf` L2754-2762, `cachedGenerated` L2763-2778, `refuseMistypedCommand` L2779-2804, `runCli` L2805-2886, `runMain` L2887-2903.

## Lead decisions

## Open questions

1. **Declaration home.** Manifest field (`PluginManifest.cli`/`.tui`, static, proposed) vs a runtime contribution
   (`exposeTools` `Command` entry or a `UiContribution` `TuiScreen` variant, needs a boot to discover). Proposed: manifest
   for discovery; a later `cli.commands` query can expose the same data to agents/web if wanted.
2. **Help text parity.** Flags generated from a Schema may word `--help` differently from today's hand-written
   descriptions. Accept regenerated help (output parity only), or require byte-identical help?
3. **Context fills.** Many moves exist only because a command fills `project` from cwd or a thread from `MAO_THREAD_ID`
   (`workspaces *`, `threads *`). A generated `cli.fill: { project: 'cwd' }` would turn ~8 moves into deletes. Worth a
   small exposure extension?
4. **Exposure ownership.** `plugins/mcp/src/harness-exposures.ts` (1,269 lines) declares other plugins' exposures:
   same rule-1 smell for the generated half. Separate plan to move them into owning plugins?
5. **TUI cards and slots.** Approval/review cards and the inbox overlay are domain views in the TUI shell. A
   `tui.card:<type>` slot (web's `timeline.card:*`) would make them plugin contributions; in scope later or now?
6. **Third-party TUI over `--url`.** A remote server's installed plugin has no local `./tui/*` module: hide the screen
   (proposed), or serve it via `ui.module` like web `Module` sources (code from a server into a terminal process)?
7. **Subscriptions as generated commands.** Seven moves are streams (`runs watch`, `drafts watch`, `processes logs -f`…).
   A generated `watch` form for `Internal` subscriptions with a per-event `render` would delete them instead.

## Lead decisions (2026-11-27)
1. Commands and screens are declared in the static plugin manifest, so `--help`, completions and the typo guard need no boot.
2. Command output stays byte-identical (render-parity); `--help` wording may change where flags come from a Schema, reviewed in the recorded baselines.
3. Yes: an exposure field that fills `project` from the current folder and `thread` from `MAO_THREAD_ID`.
4. Yes: moving `harness-exposures.ts` entries into their plugins, and TUI card slots, get their own plans.
