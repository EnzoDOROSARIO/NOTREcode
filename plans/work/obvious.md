> Status (2026-11-27): **Landed with follow-ups**. Rule and check, group/typo handling, recovery hints, setup/doctor, cleanup and fast import: sxowooxo, knttqrml, kwqwrqnk, umvwxymz, nxmztnul, kuktmnwy, mwsqoqrs; secret work is tracked separately.

# Plan: obvious — "obvious or guided" golden rule, its checks, and the audit fixes (incl. `mao setup`)

Planner: p-obvious, 2026-11-26. Base `main@origin` = `1019bd11`. Executors: DeepSeek Flash, brief
`.agents/skills/plan-and-delegate/references/executor-brief.md`; workspace `node tooling/agent-workspace/main.ts <name>`,
then `pnpm install --offline --frozen-lockfile`. Read AGENTS.md + PRINCIPLES.md. `node --run <script>` (args after `--`).
Default test timeout 2 s; a test that boots the runtime sets its own with a `// reason`. Load average was 38–69 while
auditing: every timing below is inflated, so no wall-clock assertions; rerun a timeout alone.
**Not in this plan (x-cli-obvious owns it):** top-level typo guard (`unknownCommand`, `cli.ts:2113`, `seerve`→ lists
`server` before `serve`), the 2 trust INFO lines, zero-config `mao serve`. Do not touch those lines.

## 1. Goal and measured evidence

User (2026-11-26): "the mao CLI (and MCP and web UI and TUI) should be OBVIOUS to use … or guide the user/agent with
hints. This should be a golden rule." Audit: scratch `HOME`/`MAOCODE_HOME` under the planner scratchpad, project dir
empty, `M="node apps/cli/src/main.ts"`, `</dev/null`, NO_COLOR. 92 groups × {bare, `zzbogus`, `--bogus-flag`} = 248 runs,
plus near-miss typos and a setup run. No run printed nothing or timed out; no INFO line appeared without a trusted
`.maocode/`. Findings (F#), evidence = command → output:

| F | Severity | Command → what happens |
| - | -------- | ---------------------- |
| F1 | blocker | `mao setup --yes` (with a Codex login) → `✓ Turn on the runtimes` … `setup complete`; then `mao status`, `mao config get …`, `mao config set …` all → `error: GenerationRejected` / `hint: Fix each listed resolution error` **and no list**. Minimal repro: config `{"plugins":{"builtin":{"agent-runtimes":{"enabled":true}}}}` → `mao status` rejected. `mao doctor` on that home says `ok config` and `ok model`. Way out (undiscoverable): `mao plugins disable agent-runtimes`. |
| F2 | blocker | After F1's setup, `mao -p hi` → `No model account is set up yet, so this is the offline fallback answering`, though setup said `✓ Use this agent: codex` and doctor says `a signed-in subscription agent answers turns`. `mao agents list` → `codex  offline/default … The default coding agent. (default)`: `agent-loop.defaultAgent` renames the native default agent instead of selecting the runtime agent. |
| F3 | high | Bare generated groups listed in `mao --help` → `error: unknown command models` (also `agents`, `artifacts`, `backup`, `code`, `compositions`, `health`, `watchtower`), while `mao models list` works. Root cause: `apps/cli/src/exposed/load.ts:7` puts `Object.keys(commandGroups)` (description-only entries in `command-table.ts:59-96`) into `handWrittenRoots`, so `needsCurrent(['models'])` is false and the generated table never loads. |
| F4 | high | `mao setup` (non-tty) and `--yes` print `setup complete` while the default model is `offline/default` (`✓ Use this model: offline/default`) and 4 optional steps are left; interactive `summarize` (`setup.ts:131`) ignores failed outcomes, so a failed step still ends in `setup complete` (user report 6). |
| F5 | high | API-key step: prompt `Secret alias (the key is read from MAOCODE_SECRET_<alias>)`; empty alias → `plugins.configure` with `secret:` → `error: the config of models is invalid: accounts.0.apiKey: Expected a string matching the RegExp ^secret:[A-Za-z_][A-Za-z0-9_]*$` (`onboarding.ts:89-106`). No secret store exists: `mao secrets set FOO` → `Unexpected positional arguments`; only env vars. |
| F6 | high | Sessions: `sessions index` 128 s for 337 files (947 MB clone of `~/.claude/projects`), re-run **199 s, `indexed 275 · unchanged 61`**, `ops run sessions.importRecent {"limit":3}` 165 s. Root cause: 275 of 337 files are `*/subagents/*.jsonl` that carry their parent's `sessionId`, so the key `claude:<sessionId>` (`plugin.ts:220`, `formats.ts:181`) collides: `sessions_index` has 61 rows for 337 paths, `store.files` never matches, every run re-parses 275 files; `importRecent` (`plugin.ts:388`) runs a full `indexAll` before importing 3. Also 1 file failed: `68699099 bytes, over the 67108864-byte limit` (fine, but the report line is the only hint). |
| F7 | high | "Use this agent: codex: ran, but the check still fails — <step hint>" (`setup.ts:118`): the message repeats the static hint, never the observed value; the check (`onboarding.ts:52`, `models.recommend.agents` ∈ `[[],null]`) reads `config.get agent-loop.defaultAgent` `settings[0]`, which a project/profile layer can shadow. Not reproduced on scratch (passed there): the message must say why. |
| F8 | medium | MCP tool errors: `plugins/mcp/src/server.ts:86-100` builds the text the agent reads without `error.hint` for `OperationDenied`, `InvalidInput`, `OperationFailed` (raw `JSON.stringify(error.error)`), default. |
| F9 | medium | Hand-edit-JSON hints (18 files): `mao federation`/`accept` → `Set "federation": { "enabled": true, … } in ~/.maocode/config.json`; identity, fleet, compute, serve port, page, web-tools search, discovery, builtins load failure, models `provider.ts:241`, onboarding `model-account` command. `mao config set federation.enabled true` works (verified) — say that instead. |
| F10 | medium | Bare command with a required argument → error only, no help: `chat`, `wake`, `share`, `accept`, `tool`, `completions` (`Missing required argument: …`), generated `context`, `mode`, `handoff`, `members`, `instructions` (`mao context needs <thread-id>`). |
| F11 | medium | `--jsno` (global-flag typo) → `Unrecognized flag: --jsno` with no suggestion (local flags do suggest: `--limt` → `--limit`). `mao ops run threads.lst` / `mao tool threads.lst` → no did-you-mean (`ops.ts:63` has one only for `ops`'s own path). |
| F12 | medium | `mao -p hi` / `mao chat new hi` on a fresh home → `AgentModelMissing (agent default)` / `hint: … or set a model on agent default or defaultModel in the agent-loop config`; setup meanwhile promises "the offline demo answers until then". Hint should be `mao setup` / `mao config set agent-loop.defaultModel <id>`. |
| F13 | low | `mao leftovers` prints 5 blank lines before `No leftovers.`; `mao activity` prints a raw plugin content hash (`e3b0c442…`) as an activity line. |
| F14 | low | `mao code` → `Did you mean compute, config, completions?` (F3 + prefix heuristic; heuristic is x-cli's). |
| F15 | ⚠ unverified | `mao tui` under `script(1)` on a fresh home wrote 0 bytes in 25 s and ignored `q` (load 60; pty via pipe may be the cause). Web first run blocked on `mao serve` (x-cli-obvious). |

Static scan: 304 `Schema.TaggedError` classes, 3 without a `hint` field (`plugins/acp/src/json-rpc.ts` `AcpRpcError`,
`plugins/artifacts/src/blob-store.ts` `BlobStoreFailure`, `packages/runtime-contracts/src/secrets.ts` `SecretNotFound`).
The gap is rendering and wording, not missing fields.

## 2. The rule text (chunk R)

`AGENTS.md`, after golden rule 10:

```md
11. **Obvious or guided.** Every surface (CLI, MCP, web, TUI, setup) does what a first-time user or agent expects. Where it cannot, it names the one next step, a command to copy or a setup step, never a dead end and never "edit this JSON". A bare command group prints its help; an unknown command, flag or operation gets a did-you-mean; normal output carries no logs. `node --run obvious:check` proves it.
```

`PRINCIPLES.md` › Engineering, new item 9: `**Obvious by default, guided otherwise.** The first thing a person or agent
tries works; where setup is needed, the surface says the next step in the user's words, not the config schema's.`
Decision test, new item 12: `Would a first-time user or agent succeed on instinct, and where not, does it say the one next step?`
`AGENTS.md` › Writing plugins rule 4 gains: `… Never a dead-end message; the hint is a command or a setting, not a JSON
file edit (rule 11).` `package.json`: `"obvious:check": "vitest run apps/cli/test/obvious.test.ts plugins/mcp/test/obvious.test.ts tooling/obvious"`.
Check: `node tooling/agents-md/main.ts` (or its test) passes; `node --run fmt:check`.

## 3. Chunks (disjoint files; failing test first, keep the "before" failure line for the report)

| Chunk | Executor | Files (only these) |
| ----- | -------- | ------------------ |
| R rule+check wiring | lead | `AGENTS.md`, `PRINCIPLES.md`, `package.json` |
| A bare groups + did-you-mean | exec-1, **after x-cli-obvious lands** | `apps/cli/src/exposed/{load,commands}.ts`, `apps/cli/src/cli.ts` (only `fromParseError` and the `catchIf` in `runCli`), `apps/cli/src/commands/{ops,tools}.ts`, new `apps/cli/test/obvious.test.ts` |
| B error rendering + JSON-edit hints | exec-2 | `apps/cli/src/errors.ts`, `apps/cli/src/commands/{federation,identity,fleet,compute,page,threads}.ts`, `apps/cli/src/command-table.ts` (descriptions only), `plugins/web-tools/src/{providers,search}.ts`, `plugins/discovery/src/plugin.ts`, `packages/runtime/src/builtins.ts:564`, `plugins/models/src/provider.ts:241`, `plugins/agent-loop` hint for `AgentModelMissing`, new `tooling/obvious/hints.test.ts`, `apps/cli/test/errors.test.ts` |
| C MCP hints | exec-3 | `plugins/mcp/src/server.ts`, new `plugins/mcp/test/obvious.test.ts` |
| D runtimes break the generation | exec-4 | `plugins/agent-runtimes/src/**`, `plugins/ai-accounts/src/subscription-route.ts`, `plugins/agent-loop/src/**` (default-agent selection only), `packages/runtime/src/doctor-plugin.ts`, tests beside them |
| E setup flow | exec-5 | `apps/cli/src/commands/setup.ts`, `plugins/plugin-manager/src/onboarding.ts`, `apps/cli/test/setup.test.ts`, `plugins/plugin-manager/test/manager.test.ts` |
| F secret store | exec-6 | new `packages/runtime/src/secrets-file.ts`, `packages/runtime/src/{secrets,profiles}.ts` (layer wiring), `packages/runtime-contracts/src/secrets.ts` (`secrets.set` op + `SecretNotFound.hint`), tests |
| G sessions speed | exec-7 | `plugins/sessions/src/{sources,formats,plugin,store}.ts`, `plugins/sessions/test/**`, new `plugins/sessions/bench/import-recent.ts` |
| H small output fixes | exec-8 | `apps/cli/src/commands/leftovers*` / the leftovers render exposure, the activity render of plugin events, `plugins/acp/src/json-rpc.ts`, `plugins/artifacts/src/blob-store.ts` |

E depends on F's `secrets.set` op id only (contract below); E can land first with the prompt behind a check that the op
is registered. Never touch: the other session's files (`apps/web/src/web/{main,errors,thread-panel}.ts`,
`apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`,
`plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`), x-cli-obvious's lines (§ header), `AGENTS.md`/`PRINCIPLES.md` (lead).

### Chunk A — every group answers, every typo gets a suggestion (F3, F10, F11)

1. Test first, `apps/cli/test/obvious.test.ts` (`runCliIn` + `scratch` from `test/harness.ts`, `it.live`, timeout 60 s
   `// boots the runtime once per group`). Read the group list from `mao --help` output (`SUBCOMMANDS` and `GENERATED`
   sections). Skip `acp serve repl tui worker get-help assist join` (stdin servers / interactive). Assertions:
   1. bare `[group]`: stdout+stderr non-empty, never `unknown command`; when it fails with `missing_required`, the
      output also contains `USAGE` (its help).
   2. `[group, 'lsit']` for a group with a `list` subcommand → stderr contains `Did you mean` and `list`.
   3. `['status', '--jsno']` → `--json`; `['ops', 'run', 'threads.lst']` and `['tool', 'threads.lst']` → `threads.list`.
   Before: 8 groups fail 1, every row of 3 fails. Run: `pnpm exec vitest run apps/cli/test/obvious.test.ts`.
2. `exposed/load.ts:7`: build `handWrittenRoots` from `commandTable` paths and the real hand-written groups only, i.e.
   drop description-only `commandGroups` keys: `const handWrittenRoots = new Set(commandTable.map(entry => entry.path.split(' ')[0] ?? ''))`
   plus `'op'`. Keep `handWrittenPaths` as is. Check 1.1 rows for `models agents artifacts backup code compositions health watchtower` pass.
3. Bare + missing required → help: in `runCli`'s `catchIf` (`cli.ts:2407-2413`), when `error._tag === 'ShowHelp'`, every
   `error.errors` entry is a missing argument/option, and the argv after `error.commandPath` is empty, first run
   `Command.runWith(command, { version })([...error.commandPath.slice(1), '--help'])` (prints help), then fail as today
   (exit 2 kept). For generated handlers (`exposed/commands.ts` `handle`, message `mao X needs <…>`), do the same when no
   argument and no `--input` was given.
4. Global flag suggestion: in `fromParseError` (`cli.ts:2351`), for an unrecognized flag with no suggestion from Effect
   CLI, compare against `['--json','--quiet','--no-color','--help','--version','--safe','--profile']` with Levenshtein ≤ 2
   and prepend `Did you mean --json? ` to the hint.
5. Unknown operation suggestion in `commands/ops.ts` (`ops run`) and `commands/tools.ts` (`tool`): reuse the closest-ids
   helper `ops.ts:63` already has (export it once from `ops.ts`, do not copy it).
Done: `pnpm exec vitest run apps/cli/test/obvious.test.ts apps/cli/test/cli.test.ts apps/cli/test/generated.test.ts` green.

### Chunk B — errors say what failed and the command that fixes it (F1 render, F9, F12)

1. Test first `apps/cli/test/errors.test.ts`: `cliErrors.renderError(new GenerationRejected({ errors: [resolutionError(...)], hint }))`
   → message contains the operation id and each error's message; hint contains each error's hint. Before: message is `GenerationRejected`.
   Fix in `errors.ts` `messageOf`/`describeTagged`: when the value has an `errors` array of `{ kind, operationId, message, hint? }`, render
   `GenerationRejected: <kind> <operationId>: <message>` per line (max 5, then `… and N more`), hints joined with `; `.
2. New `tooling/obvious/hints.test.ts` (no runtime boot): scan `plugins/*/src`, `packages/*/src`, `apps/cli/src` `*.ts`
   string literals for the regexes `in (~\/\.maocode\/)?config\.json`, `"\w+": \{` inside a `hint`/`message`/`setup`
   string, and `'\{"` command examples. Allowlist file `tooling/obvious/allow.json` with `{ path, reason }` entries,
   initially exactly the doc comments (budgets `engine.ts:22`, `plugin.ts:33`, `tui.ts:32`, `config.ts:138,204`,
   `backup-contracts.ts:98`). Before: fails listing the 18 files of F9.
3. Rewrite each hit to a command: `mao config set federation.enabled true` (+ `federation.publicUrl http://<host>:<port>`),
   `mao config set fleet.enabled true`, `mao config set fleet.compute.enabled true`, `mao config set server.port <n>`,
   `mao plugins enable webmcp`, web-tools: `mao config set web-tools.search.providers '[{"id":"duckduckgo"}]'` is
   still JSON → instead name `mao setup` step or `mao web providers` + `mao secrets set BRAVE` (chunk F) and the
   one-line `mao config set` per provider; `builtins.ts:564` → `mao plugins configure <id>` / `mao plugins disable <id>`.
   `AgentModelMissing` hint → `Run \`mao setup\` to connect a model, or \`mao config set agent-loop.defaultModel <provider/model>\` (\`mao models list\`).`
   Rerun step 2 until green, plus `pnpm exec vitest related <changed files> --run`.

### Chunk C — MCP errors an agent can act on (F8)

1. Test first `plugins/mcp/test/obvious.test.ts`: serve tools in-process (copy the setup of the existing MCP server test
   in `plugins/mcp/test/`), call (a) a tool with invalid input, (b) an operation whose impl fails with a hinted tagged
   error, (c) a denied call. Assert `isError` and the first text block contains `next: ` followed by the wire error's
   `hint`. Before: (a)(b)(c) lack the hint.
2. `server.ts` `errorResult`: keep the existing first sentence per tag, but for `OperationFailed` use the decoded
   message (the `ErrorDetail` approach of `apps/cli/src/errors.ts`) instead of `JSON.stringify`, and append
   `\nnext: ${error.hint}` whenever `hint` is a non-empty string. Same for the `tools.call` not-found text: add the
   closest exposed ids (Levenshtein ≤ 3, max 3).

### Chunk D — enabling agent runtimes never bricks the CLI; the default agent really answers (F1, F2, F7 cause)

1. Reproduce first with chunk B's renderer (or `--json` + a temporary log of `error.errors`): scratch home with config
   `{"plugins":{"builtin":{"agent-runtimes":{"enabled":true}}}}`, `mao status` → record the resolution errors in the
   report. Hypothesis to test: two `impl`s in one slot when agent-runtimes registers `codex`/`claude-code` alongside an
   agent-loop contribution under the same id or op; `ops list` boots fine, `status` (its capabilities set) does not.
2. Regression test beside the faulty plugin: a kernel with the minimal builtins + agent-runtimes enabled →
   `runtime.info` answers. Fix with `overrides`/scope/strength, never load order (AGENTS.md architecture rule 3).
3. F2: test in `plugins/agent-loop` (or ai-accounts): config `agent-loop.defaultAgent: codex` with agent-runtimes
   loaded → `agents.list` marks the runtime agent `codex` as default and the native agent keeps id `default`; a headless
   turn resolves agent `codex`. Before: the native agent is listed as `codex` with `offline/default`.
4. `doctor-plugin.ts`: the `config` check boots the same capabilities as `status` and reports `fail` with the
   resolution errors and `mao plugins disable <plugin>`; the `model` check says `ok` only if the default agent resolves
   to a runtime agent or a usable model. Test in `packages/runtime/test/doctor*.test.ts`.

### Chunk E — `mao setup`: only questions a newcomer understands, an honest ending (user report items 3–6)

1. `onboarding.ts` model-account step (L89-106): prompts become `provider` (choices) and `key` with a new prompt kind
   `secret: true`; the action calls `secrets.set` (chunk F contract: input `{ value: Redacted string, alias?: string }`,
   output `{ alias, store: 'keychain'|'file', location }`) then `plugins.configure` with `secret:<alias>`. The alias is
   generated `<PROVIDER>_API_KEY` (suffix `_2`… when taken). `command` becomes `mao setup` (no JSON).
2. `setup.ts` interactive: a `secret` prompt uses `Prompt.Password` (exists: `effect/cli/Prompt.d.ts:948`); empty answer
   → `skipped: no key entered → mao setup` (no call); a call failure → re-ask once, then `skipped: <failure.message> →
   <step.command>`. Never print a Schema path: map `InvalidInput`/config-decode failures to `that key was not accepted`.
3. `walk` (L105-122): replace `ran, but the check still fails — ${next.hint}` with
   `${message}: did not take effect (<check.operation> <check.path> is <observed JSON, 80 chars>) → ${step.command}`;
   needs the observed value: add `observed` to `OnboardingStepStatus` in plugin-manager's check evaluation (`valueAt`).
4. `summarize`: takes `outcomes` too. Failed or skipped optional steps print `skipped: <reason> → <command>` lines; the
   last line is `ready: <what works> · next: <one command>` where "what works" is the default agent or model from
   `models.recommend` (`offline demo only` when that is all), and `setup complete` is printed only when no step failed
   and the model is not the offline fallback. Same in the non-tty and `--yes` paths (L263, L276).
5. Progress + cancel: for an action that streams or runs > 1 step (`sessions.importRecent`), print `… <label>` before
   the call and the elapsed seconds after; Ctrl-C interrupts the call and records `left for later` (interrupt, not
   exit). Test with `startCli` + `stop`.
6. Snappiness: `walk` calls `status` twice per step (L106, L112), and each status re-runs every step's check
   (`models.recommend` spawns CLI auth checks). Add `plugins/plugin-manager/bench/onboarding-walk.ts` counting
   `onboarding.status` invocations and timing one walk with the scripted model; then reuse the post-action status as
   the next iteration's status (one status per step). Record before/after numbers in the change description.
Tests (`apps/cli/test/setup.test.ts`, failing first): (a) empty key → output has `skipped:` and no `Expected a string
matching`; (b) a failing optional step → last line is not `setup complete`; (c) after `--yes` with only the offline
model → last line starts with `ready: offline demo only · next: mao setup`.

### Chunk F — a place to put a key without knowing what an alias is (F5)

1. Op `secrets.set` in `packages/runtime-contracts/src/secrets.ts` (exposure: write, CLI `mao secrets set <alias>`
   reading the value from a hidden prompt or stdin, never a flag; description says it runs only when the user asked).
   Authz: installation owner only (same group as `config.set` at installation scope); denial test: a peer/remote
   caller gets `OperationDenied`. The value is `Redacted` end-to-end; never logged, never returned.
2. Store (`secrets-file.ts`): macOS → `security add-generic-password -s maocode -a <alias> -w` via `effect/process`
   when `security` exists; otherwise `<home>/secrets.json` written 0600 (`FileSystem.chmod`). `layerEnvSecrets`
   resolution order: env `MAOCODE_SECRET_<ALIAS>` → mapping → store. `secrets.list` shows `store: keychain|file|env`.
3. `SecretNotFound` gains `hint: 'Run \`mao secrets set <ALIAS>\` (asks for the value), or export MAOCODE_SECRET_<ALIAS>.'`
Tests: set → resolve round trip with the file store in a scratch home (mode `0o600` asserted); keychain path skipped
when `security` is absent; the value never appears in `secrets.list` or the CLI output.

### Chunk G — import 3 sessions in seconds, not minutes (F6)

1. Test first (`plugins/sessions/test/`): fixture tree with `p/<id>.jsonl` and `p/<id>/subagents/agent-1.jsonl` sharing
   `sessionId`; index twice → second report `unchanged` equals `scanned`. Before: the subagent file re-indexes every run.
2. Fix: Claude discovery (`sources.ts:33` roots / `formats.ts` claude parser) skips `*/subagents/*.jsonl` (they are
   side chains of the parent session; the parent already holds the user-visible turns). If kept later, key them
   `claude:<sessionId>:<agentId>` instead.
3. `importRecent` (`plugin.ts:388`): do not `indexAll` first. Pick the N newest candidates by file mtime from
   `discovery.discover` (stat only), index just those, import them, and leave the full index to `sessions index` or
   the bulk lane. Test: with 50 fixture files and limit 3, `candidate.load` runs ≤ 3 times (count through a test hook
   on the discovery layer, not a mock).
4. Bench `plugins/sessions/bench/import-recent.ts` on a scratch clone (`/bin/cp -cR ~/.claude/projects <scratch>/.claude/projects`,
   read-only source); before 165 s at load ~60 on this machine; record after.

### Chunk H — small output fixes (F13, the 3 hint-less errors)

1. `mao leftovers`: no blank lines before `No leftovers.` (find the render exposure in `plugins/leftovers`); test the
   rendered output starts with `No leftovers.` on an empty home.
2. `mao activity`: a plugin activity line shows the plugin id and version, not the content hash.
3. Add `hint` to `AcpRpcError`, `BlobStoreFailure` (with the recovery each implies). Then the rule in step R/B's
   `tooling/obvious/hints.test.ts` also asserts every `Schema.TaggedError` field set has `hint` (count = 304/304).

## 4. Done criteria (lead, after all chunks)

1. `pnpm exec vitest run apps/cli/test/obvious.test.ts plugins/mcp/test/obvious.test.ts tooling/obvious` → all pass.
2. `node --run obvious:check` → pass; `node --run features:check`, `node --run lint`, `node --run typecheck`, `node --run fmt:check`.
3. Manual re-run of the audit (`groups × bare/typo/flag`, script in the planner report) on a scratch home: 0
   `unknown command` for listed groups, 0 `config.json` hints; `setup --yes` then `mao status` exits 0.
4. Recorded CLI output (golden rule 9) for `mao setup --yes` end lines and one bare-group help, `MAOCODE_SCREENSHOTS=1`.

## 5. Traps

1. Under load, one `mao` call takes 3–20 s (status 9 s, user CPU 1.3 s): never assert time; share one scratch home per test file.
2. `CODEX_HOME` in the environment makes a scratch `setup --yes` adopt the real `~/.codex` login: unset it in tests.
3. `config set` on a home where `agent-runtimes` is enabled fails (F1): build fixtures by writing `config.json` directly.
4. Effect CLI's `ShowHelp` with empty `errors` is the "help was asked" path; do not turn it into a failure.
5. `node --run` drops a bare argument: `node --run audit -- plugins/x`.

## Lead decisions 2026-11-26 18:50

1. Secret storage: secrets-store.md replaces chunk F.
2. A bare command needing an argument prints its help and exits 2.
3. Chunk A queues behind x-cli-obvious (cli.ts parse errors).
4. `agent-loop.defaultAgent` selects an agent by id (chunk D), never renames the native agent.
5. Chunk D starts after the accounts integration lands (it already fixes agent-runtimes requirements + GenerationRejected listing).
6. Lead lands the rule text (R) now; `obvious:check` is named in the rule only when the script exists (chunk A).
