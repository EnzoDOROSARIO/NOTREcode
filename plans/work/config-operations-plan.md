# Config-defined operations and contributions

Status: plan, nothing built (2026-12-05, owner ask round 31). Owner decisions are the `OPEN` rows in §8.

## 1. Outcome

A person, or an agent the person asks, adds one or many small scripts **in configuration**, without writing,
packaging or updating a plugin:

1. a hook at any phase (`admit`, `prepare`, `around`, `impl`, `finalize`, `observe`) of any operation ("before
   `vcs.push`, run my lint and deny when it fails", "after a thread finishes, post a summary to my webhook", "pick
   another model for this project's threads");
2. a new operation, written as code or as a sequence of steps that call other operations.

Each one behaves exactly as if a plugin declared it: exposed on every channel (agent tool, MCP tool, `notre` command,
palette), ordered by bands and `before`/`after`, hot-reloaded make-before-break, recorded by content hash, reverted on
probation defects, revertable by `plugins.revert`, explained by `operations.explain`, arranged by compositions.

## 2. What already exists (the seams this lands on)

| Seam | Where | What it gives this plan |
| ---- | ----- | ----------------------- |
| Contribution specs, six phases, bands, `before`/`after`, `match.keys`, `scope` | `packages/kernel/src/contribution.ts:8-77` | The exact contract a script hook must satisfy; nothing new in the kernel. |
| Deterministic ordering, impl selection, observer failure reporting | `packages/kernel/src/plan.ts:66-126`, `:139-174`, `:187-199` | Script hooks order and conflict like any contribution; a failing observer is reported, never reaches the caller. |
| Hot plugin host: sources, content-hash versions, probation revert, `plugins.history` / `plugins.revert`, `sourceTrust` | `packages/plugin-host/src/plugin-host.ts:34-78`, README §What it provides | Versioning, revert after restart and trust gating for free. |
| Data loaders (`ModuleLoader`: a data file becomes a plugin, stamped with its hash) | `plugin-host.ts:81-92` | A scripts file becomes a plugin without a package. |
| Isolated tier: one `node --permission` child per plugin per generation, proxy contributions over a Schema'd JSON-lines bridge, grants, network deny wrapper | `packages/plugin-host/README.md` §Isolation (items 1-12; 122 µs per isolated impl round trip) | The process model for script handlers, `around` across the bridge included. |
| Code sandbox: V8 context, TypeScript stripped, typed `api` generated from the registry, call allowlist, call cap, timeout, memory cap, replay journal | `plugins/codemode/src/sandbox.ts:9-140`, `declarations.ts`, `journal.ts` | What runs *inside* the child: the `api` surface, the `.d.ts` agents typecheck against, the limits. |
| Compositions: layered data (store, `<home>/compositions`, trusted project), `use` blocks (`compositions/deny`, `compositions/ask`, `external-hooks/command`), agents propose / person approves, dry-run plan preview, rollback | `plugins/compositions/README.md`, `src/blocks.ts:25-90` | Data-only hooks already exist; the proposal inbox and the before/after plan preview are reused for scripts. |
| External hooks: Claude Code hooks, approval per content hash (`external_hook_approvals`), project trust pin | `plugins/external-hooks/README.md` §Sources and approval | The approval-by-hash pattern and its store. |
| Page commands with `run: { _tag: 'Operation', operation, input template }` | `plugins/triggers/src/ui-metadata.ts:12-27`, `packages/runtime-contracts/src/ui.ts:260` | The templating syntax (`{input.x}`) steps reuse. |

Nothing above needs a kernel change. AGENTS.md architecture rule 4 holds: the kernel never learns what a script is.

## 3. Research (adopt-from-reference + ask-rephrased)

External sources are cited from the helpers' answers and prior knowledge; URLs not fetched this session are marked ⚠.

| Item | Source | Verdict | Why | Where it lands |
| ---- | ------ | ------- | --- | -------------- |
| Hooks keyed by lifecycle event + matcher, user / project / local scopes | Claude Code hooks ([docs](https://docs.anthropic.com/en/docs/claude-code/hooks)); our `external-hooks` already runs them | adapt | Same shape, but typed results instead of exit codes and stdout | §4 hook declaration |
| Trigger → condition → action as data, manual Run, per-run step trace, run `mode` | Home Assistant automations ([docs](https://www.home-assistant.io/docs/automation/) ⚠) | adapt | Run button and per-run trace map onto `scripts.test` and `notre traces`; triggers stay the `triggers` plugin's job | S5, S7 |
| One TypeScript file per script, every save a version, restore any | Val Town ([docs](https://docs.val.town/) ⚠) | adopt | Plugin-host already versions by hash | §4 file, S2 |
| Approval keyed on exact content, any edit re-asks | direnv `allow` (⚠ hash vs mtime unverified) | adopt | Already our external-hooks pattern | S3 |
| Per-script capability grants (`--allow-net=host`) | Deno permissions ([docs](https://docs.deno.com/runtime/fundamentals/security/) ⚠) | adapt | Expressed as the isolated tier's `grants`, plus a `calls` allowlist | §4 grants |
| Secrets as bindings, never values in code | Cloudflare Workers bindings ([docs](https://developers.cloudflare.com/workers/) ⚠) | adapt | Round 2: the child gets an opaque handle; only host operations resolve it | §5 |
| `steps:` with `${{ steps.x.outputs }}` references | GitHub Actions / HA action lists | adopt | Data-only operations without a sandbox | S1 |
| Code nodes inside a visual flow editor | n8n Code node ([docs](https://docs.n8n.io/code/code-node/) ⚠), Node-RED function node | reject | A canvas editor is heavy and unreadable at 390 px; our plan graph already draws the result | — |
| Code step with `inputData` → `output` object | Zapier Code steps | reject | Single-shot, no ordering; covered by an `impl` step | — |
| User scripts with full app API in-process | Obsidian Templater, Hammerspoon (Lua with full OS access) | reject | No isolation; the reason we sandbox | — |
| Deploy a TS function, run in an isolate | Cloudflare Workers, Deno Deploy | defer | Same file in a Worker isolate (Dynamic Worker Loader) once Workers cores host plugins | §9, plans/31 |
| Script metadata in comments (`@raycast.mode`, `refreshTime`) | Raycast script commands ([repo](https://github.com/raycast/script-commands)) | reject here | UI-side; see [config-islands-plan](config-islands-plan.md) | — |
| Shadow mode: a new hook first runs as an observer and replays recent real calls ("would have denied 3") | round-1 helper idea | adapt | Live shadow (observe-only) is cheap; replay needs recorded inputs, which traces deliberately do not keep | S6 |

**Round 1** (no default; one Opus helper, a DeepSeek seat could not start: the subagent pool was full): one file per
script with a default export declaring its target; run in the existing V8 sandbox; typed results; steps as data;
project scripts trusted by content hash; agents propose, people approve; `--no-scripts`; a test mode where calls are
recorded, not executed; shadow replay.

**Round 2** (our default shown) changed the plan in these places, all adopted unless an `OPEN` row says otherwise:

1. Any content hash nobody approved starts **pending at every scope**, because an agent with a shell can write
   `<home>/scripts/x.ts` and bypass `scripts.propose` (riskiest assumption of the default). → `OPEN` O6.
2. No home-made schema builder: scripts declare input and output with `effect/Schema`, the one contract system
   (golden rule 15).
3. Fold data-only operations into compositions instead of a second data loader. → `OPEN` O3 (disagreement recorded).
4. Secrets never enter the child: handles only, resolved by host operations.
5. `match` is evaluated host-side, so a call that does not match never crosses the bridge (fast path stays fast).
   The helper also proposed dropping `around`; rejected, because the isolated tier already proxies `around`.
6. A `calls` allowlist per file, enforced by the sandbox and shown at approval, plus a re-entrancy guard.
7. The child starts on first match and exits when idle (golden rule 10: unused costs nothing).
8. A reverted or disabled guard is visible (notification + status item), never a silent security change.

## 4. The file

Location (`DECIDED`: plugin-host sources with a loader, gated like `*.plugin.ts`):

| Scope | Directory | Loads when |
| ----- | --------- | ---------- |
| installation | `<home>/scripts/*.ts` | its hash is approved (O6) |
| project | `<project>/.notrecode/scripts/*.ts` | project trusted (`notre trust grant`) and hash approved |
| thread | `<home>/threads/<id>/scripts/*.ts`, contributions scoped `{ level: 'thread', id }` | O4 |

Format (`DECIDED` unless O3 changes the data-only path): one TypeScript file, erasable syntax only, no imports except
the two the runner provides (`notrecode:scripts`, `effect` for `Schema`):

```ts
import { scripts, hook, operation, step } from 'notrecode:scripts'
import { Schema } from 'effect'

export default scripts({
  grants: { net: ['hooks.example.com'] },
  calls: ['shell.run', 'web.fetch', 'vcs.log', 'agent.delegate'],
  hooks: [
    hook({ operation: 'vcs.push', phase: 'admit', band: 'policy', failure: 'closed' }, async (input, ctx) => {
      const lint = await ctx.api.shell.run({ command: 'pnpm lint' })
      return lint.exitCode === 0 ? ctx.allow() : ctx.deny(`lint failed:\n${lint.stdout.slice(-400)}`)
    }),
    hook({ operation: 'threads.archive', phase: 'observe', match: { participant: 'agent' } }, async (event, ctx) => {
      if (event._tag === 'Succeeded') await ctx.api.web.fetch({ url: 'https://hooks.example.com/done', auth: 'secret:HOOK' })
    }),
  ],
  operations: [
    operation({
      id: 'my.release-notes',
      description: 'Drafts release notes from the revisions since the last tag. Run only when the user asked.',
      kind: 'mutation',
      exposed: true,
      input: Schema.Struct({ since: Schema.optional(Schema.String) }),
      output: Schema.Struct({ markdown: Schema.String }),
      steps: [
        step('log', 'vcs.log', { revset: '{input.since|default:"tags()"}..@' }),
        step('draft', 'agent.delegate', { prompt: 'Release notes for:\n{steps.log.output.text}' }),
      ],
      result: { markdown: '{steps.draft.output.answer}' },
    }),
  ],
})
```

1. A hook becomes the contribution `scripts:<scope>/<file>/<name>` (name defaults to `<phase>-<operation>`), so
   compositions can move or disable it and `operations.explain` lists it with `file:line`.
2. An operation with `steps` and no code runs host-side (no child); one with `run: async (input, ctx) => …` runs in
   the child. Its Schemas are decoded in the child at load and sent to the host as JSON Schema; the host builds the
   operation from them so every channel (CLI flags, MCP schema, palette form) is generated as for a plugin.
3. Operation ids above are real (`vcs.push`, `vcs.log`, `web.fetch`, `agent.delegate`); their input and output field
   names are illustrative, and `web.fetch` has no `auth` field yet (S2 adds a `secret:` reference there).
4. `ctx.api` is the codemode `api` restricted to `calls`; each call is an ordinary kernel call as the script's
   participant (`script:<file>`), so guards, approvals and budgets apply.

## 5. Runtime, trust and permissions

1. `DECIDED` One runner: the isolated tier's child (lifecycle, proxy contributions, grants, network wrapper,
   probation) running the codemode sandbox runner's V8 context and `api` (O2 confirms). No new sandbox.
2. `DECIDED` Lazy and idle: the host registers proxies from the load handshake, starts the child on the first
   matching call, stops it after `scripts.idleSeconds` (default 60). `match.keys`/`participant`/`scope` are checked on
   the host before the bridge.
3. `DECIDED` Secrets: a script names `secret:ALIAS`; the value is resolved only inside host operations
   (`web.fetch { auth }`, `shell.run { env }` with `secret:` refs). The child never sees it.
4. `DECIDED` Limits per call: codemode's `timeoutMs`, `maxCalls`, `maxMemoryMb`, `maxResultBytes`; a script cannot
   call the operation it hooks from inside that hook (re-entrancy guard, typed refusal).
5. `DECIDED` Project scripts need project trust; `trust.status` lists them under `loads.scripts` and pins their hashes
   in the fingerprint (as hooks are pinned today).
6. `DECIDED` Kill switch: the `scripts` built-in is a plugin like any (golden rule 1: off, everything boots);
   `notre --no-scripts` skips the source for one process.

## 6. Agents author safely

1. `scripts.check { scope, file, content }` (query): strips and typechecks against `code.api` declarations, runs the
   load handshake in a throwaway child, returns what it declares, the `calls` and `grants` it asks for, and each
   touched operation's plan before/after (`kernel.explain` against the candidate generation, nothing swaps).
2. `scripts.test { file, target, input, execute? }` (mutation; `execute` defaults to `false`): runs one hook or
   operation; with `execute: false` every `ctx.api` call is recorded and answered with a declared fixture or refused,
   using the codemode journal's replay shape.
3. `scripts.propose { scope, file, content, reason }`: stored in the compositions proposal inbox (one inbox,
   `compositions.proposals` lists it with the check result); `scripts.approve { id, confirm: true }` is human-only
   (`Deny` for any other participant, like `compositions.approve`) and writes the file and its approval.
4. Shadow mode: `shadow: true` on a hook registers it as `observe`; its would-be verdicts land in `scripts.history`
   ("would have denied 3 of 41 calls") until a person promotes it.

## 7. Errors, probation, revert

1. A throw, a timeout or a limit is a typed `ScriptFailed { file, line, hook, message, hint }`. `admit`: `failure`
   decides (O1); `prepare`, `finalize`, `impl`, `around`: the caller gets `ScriptFailed` with the hint
   `notre scripts test <file> --target <hook>`; `observe`: reported through `onObserverFailure`, never to the caller.
2. Probation counts `ScriptFailed` as a defect for the file's version; past `maxDefects` in the window the host reverts
   to the previous hash (`plugins.history` shows `reverted`). A first version with no earlier one is disabled, not
   dropped, and a disabled or reverted `admit` raises a notification and a status item.
3. Every load attempt is in `plugins.history`; `plugins.revert` restores any earlier hash, also after a restart.

## 8. Decisions

| # | Decision | Status | Recommendation / reason |
| - | -------- | ------ | ----------------------- |
| D1 | Scripts are plugin-host data plugins, not a new registry | DECIDED | Hash versions, probation, revert, trust gating already exist (§2) |
| D2 | No kernel change; script hooks are ordinary contributions | DECIDED | Architecture rule 4 |
| D3 | Schemas are `effect/Schema` inside the script | DECIDED | Golden rule 15 (round 2) |
| D4 | Secrets as handles, resolved host-side only | DECIDED | AGENTS.md plugin rule 6 |
| D5 | `match` host-side, lazy child, idle exit | DECIDED | Fast path and startup budget |
| D6 | One proposal inbox (compositions proposals) | DECIDED | One concern, one system |
| O1 | `admit` script that throws or times out: deny (fail-closed) or allow (fail-open), by default | OPEN | Recommend closed per hook default, `failure: 'open'` opt-in; both helpers agreed after round 2 |
| O2 | Runner: codemode runner inside the isolation child, or scripts as plain isolated plugins with Effect | OPEN | Recommend the codemode runner: async functions, no Effect knowledge needed, smaller surface |
| O3 | Data-only operations (steps, no code): `steps` inside the TS file only, a `*.scripts.yaml` twin through the same loader, or a `define:` section in compositions | OPEN | Recommend TS-only in v1 (one format; the steps array is data inside it). Round-2 helper preferred compositions; rejected for now because compositions cannot declare operations (its plugin object is fixed per process) |
| O4 | Thread-scoped scripts in v1 | OPEN | Recommend defer (plans/31): lifecycle and cleanup cost before a need |
| O5 | Run Node scripts only, or also plan the Worker-isolate runner now | OPEN | Recommend Node now, Worker deferred (plans/31) |
| O6 | Who may make a new hash live: a person-only approval at every scope, or installation files apply at once as `<home>/hooks.json` does today | OPEN | Recommend pending at every scope (round-2 bypass finding); `notre scripts approve` from a terminal is one step |

## 9. Slices (failing-first tests)

Each slice is one revision; the named test fails before it.

| # | Slice | Failing-first test |
| - | ----- | ------------------ |
| S1 | `plugins/scripts` skeleton: built-in off by default, loader for `<home>/scripts/*.ts`, steps-only operations host-side | `plugins/scripts/test/steps.test.ts`: a file declaring `demo.twice` with two `echo` steps → `notre ops list` contains it, invoke returns the templated result; a step naming an unknown operation keeps the generation (`Kept`, hint names the step) |
| S2 | Child runner: codemode runner inside the isolation bridge, `hook()` for all six phases, `run` operations, lazy start, idle stop | `plugins/scripts/test/phases.test.ts`: one file per phase against a real kernel; `operations.explain(shell.run)` lists `scripts:installation/guard/admit-shell.run` after `policies` when `after` says so; no child spawned until the first matching call |
| S3 | Trust and approval: pending hashes, `scripts.list/approve/revoke`, project trust pin | `plugins/scripts/test/approval.test.ts`: an unapproved file declares nothing; approve → live; edit → pending again; untrusted project → not read |
| S4 | Errors and probation: `ScriptFailed`, `failure`, defect counting, disabled-first-version, guard-revert notice | `plugins/scripts/test/probation.test.ts` with `TestClock`: three throws in the window revert to the previous hash; `plugins.revert` restores the new one |
| S5 | `scripts.check` and `scripts.test` (recorded calls) | `plugins/scripts/test/check.test.ts`: a type error is reported with `file:line`; `execute: false` never runs `shell.run` (asserted by an observe contribution) |
| S6 | Proposals and shadow mode | `plugins/scripts/test/propose.test.ts`: an agent's `scripts.approve` is `Deny`; a person's approval writes the file; a shadow admit records "would deny" and lets the call through |
| S7 | Operations panel and plan graph: `script` badge, source and hash, Run (generated form), Test, History/Revert; doctor finding for disabled scripts | `plugins/compositions/test/operations-panel.browser.test.ts` (new case) + screenshots at 1280 and 390 |
| S8 | Project and thread scopes (after O4) | extends S3's test |

Pinned lists to update with S1 (rule 8 of the helper brief): `packages/runtime/test/builtins.test.ts`,
`runtime.test.ts`, `apps/cli/test/w1.test.ts`, `packages/runtime/distribution.json`, the TUI screen-plugins snapshot.

## 10. How they show

1. **Operations panel** (`plugins/compositions` island): a script contribution is a row like any plugin's, with a
   `script` tag, `file:line`, its hash and a History action (`plugins.history` filtered to the file) with Revert.
   A script operation has Run (form from its Schema) and Test (dry run).
2. **Plan graph** (`vtqmumktplnl`, the graph view of a plan): a script node links to its file and shows `pending`,
   `shadow`, `disabled` or `reverted` the way skipped contributions show today.
3. **CLI**: `notre scripts list|check|test|approve|revoke` are generated from the operations; `notre ops describe
   my.release-notes` shows a script operation like any.

## 11. Risks

1. An `admit` script on a hot operation pays a bridge round trip (~122 µs measured for an isolated impl) per matching
   call; `match.keys` keeps it off the rest. Measure in `plugins/scripts/bench/` before S7.
2. Typechecking in `scripts.check` needs a TypeScript checker at runtime; if it costs too much on a phone-reachable
   server, `check` strips and handshakes only, and typecheck runs where a checker is installed (unverified cost).
