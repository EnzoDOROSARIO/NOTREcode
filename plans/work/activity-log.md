> Status (2026-11-27): **Landed with scope limits**. A–E (timeline, per-kind adapters, runtime, web, logs/follow): pnpzklnx, mylluknk, ywnmxsry, xyywywsk, vkktqzqn, xtoxxkkp, mtwktvur.

# Plan: `mao activity` (one timeline) and `mao logs` (raw diagnostic logs)

Base: `main@origin` (436c9371). Names decided by the user (2026-11-26): `mao activity` / `activity.*` / web "Activity"
panel for the timeline; `mao logs` for long-lived process logs.

## 1. Goal and evidence

No single "what happened recently" read exists. History is spread over 10+ reads, each with its own retention, and no
`activity`/`log`/`logs` CLI path exists (`grep "path: 'log" apps/cli/src/command-table.ts` → 0 hits).

| Source (owner)                                                      | Read op                 | Persisted?                                    | Retention                    |
| ------------------------------------------------------------------- | ----------------------- | --------------------------------------------- | ---------------------------- |
| runs, agent turns = runs of kind `agent.turn` (runs)                | `runs.list`             | SQLite                                        | until `runs.prune`           |
| guard verdicts deny/ask/defer + `approvedBy` (observability)         | `decisions.recent`      | SQLite (`sqlDecisionRing`, profiles.ts:438)   | newest 256 rows              |
| traces, errors (tracing, OFF by default)                            | `traces.list {since}`   | SQLite                                        | 20 000 spans / 168 h         |
| background failures (health)                                        | `health.list`           | SQLite                                        | newest 500 keys              |
| trigger fires (triggers)                                            | `triggers.history`      | SQLite                                        | ⚠ not measured               |
| plugin generations loaded/rejected/reverted (plugin-host)           | `plugins.history`       | file history                                  | all                          |
| server client sessions (server-clients, **@admin**)                 | `server.history`        | SQLite                                        | 30 days                      |
| config writes                                                       | `config.changes` (sub)  | **no** (live only, process-local)             | none → not in v1             |
| MCP/plugin events                                                   | `events.recent`         | **no** (256-entry ring, process-local)        | process lifetime → not in v1 |

Correction to the lead's brief: decisions are not process-local (persisted ring since migration 002), only bounded.
Tokens/cost per turn have no per-entry read (`usage.report` aggregates only) → v1 shows turns without tokens (Q3).
The only diagnostic log file on disk is the shared daemon's `<home>/servers/<build>-<envKey>/server.log`
(`apps/cli/src/shared-server/slot.ts:51`, capped to 1 MiB tail at each start, `attach.ts:capLog`); `mao serve` logs to
stderr only; process output is already `mao processes logs [-f]`.

## 2. Design (decisions with reasons)

1. **Adopt the `leftovers` seam, unchanged in shape.** `plugins/leftovers` already is "fan out over owner-contributed
   kinds, report each kind ok/unavailable/failed, store nothing": `activity.scan` (internal, `matchKey: input =>
   input.kind`) gets one `impl` per owner kind (`whenLoaded(contribute(activityScan).impl({ match: { keys: ['run'] } }))`);
   `activity.list` fans out with `concurrency: 4`, merges newest first, cuts to `limit`. Rule 7: no new persistence,
   no per-call cost; cost per call = one bounded read per kind (each scan gets `limit` and `since`).
2. **`@maocode/activity` depends on `@maocode/kernel` + `effect` only** (same reason as leftovers: owners depend on it).
   Exposure entries and the panel are data in `src/exposures.ts`; the runtime built-in wires them.
3. **Authz (rule 11 / security floor).** Nested `kernel.invoke` does not re-check exposure, so `activity.list` would
   launder `server.history` (@admin) to a `@default` caller. Fix: each kind declares the read op it needs
   (`activityKindReads` in contracts: `run→runs.list`, `decision→decisions.recent`, `trace→traces.list`,
   `health→health.list`, `trigger→triggers.history`, `plugin→plugins.history`, `session→server.history`). Before scanning
   a kind, `activity.list` reads `CallerGrant` (`@maocode/kernel`): grant `undefined` (local process) → scan; grant set
   and missing the read op, **or a kind with no entry in the table** → kind state `withheld`, no rows, hint "Ask an
   admin, or run `mao activity` on the host." Fail closed. Exposure group: `activity.list` in `clientOperations`
   (@default); `activity.scan` internal, in no group.
4. **Entry shape** (enumerated, never spread rows): `{ id: '<kind>:<key>', kind, at, level: 'info'|'warn'|'error',
   title, detail: NullOr(String), thread: NullOr, project: NullOr, inspect: NullOr(String) }` — `inspect` is the command
   to dig in (`mao runs inspect <id>`, `mao traces get <id>`, `mao health list`, `mao triggers history --id <id>`,
   `mao plugins history`, `mao server history`; each adapter's test asserts its path exists by running the generated
   command's `--help` or `grep`ing `harness-exposures.ts`). Bounded: `title` ≤ 200 chars, `detail` ≤ 500 (truncate in the scan).
5. **Input:** `{ since?: '30m'|'2h'|'7d' (pattern ^\d+[mhd]$), kinds?: string[], thread?, project?, level?:
   'warn'|'error' (minimum level), limit?: 1..500 default 100 }` → `{ entries, kinds: KindReport[] }` with
   `KindReport = { kind, state: 'ok'|'unavailable'|'failed'|'withheld', count, message }`. `since` is parsed in the
   plugin with `Clock.currentTimeMillis` (TestClock-friendly). A scan that cannot filter by thread/project/since filters
   its own rows; `activity.list` re-applies all filters after merging (owners may over-return).
6. **`--follow` is phase 2** (`activity.follow` subscription polling `activity.list` with a cursor `at|id`, configurable
   interval, TestClock-driven test). Not in these chunks.
7. **Web: plugin `ui/activity.js` module panel (PanelKind, source `Module`)**, like `plugins/leftovers/ui/leftovers.js`.
   Not an Effect UI island: islands are registered in `apps/web/src/web/main.ts` (forbidden file) and plan 30's plugin
   UI API v2 (an Effect UI `Module` body) is `PREFERRED until built`; port the panel when v2 lands. Phone: one column,
   rows = `time · kind badge · title`, `detail` and `inspect` collapse under a 44 px row tap; filter bar = kind chips +
   level select + since select, wrapping on 390 px.
8. **`mao logs`** (CLI-local like `mao server status`, since `server.log` belongs to the CLI's shared-server slot, not
   to a kernel plugin): `mao logs` → tail of this home's daemon `server.log` (`--lines N` default 200, `-f/--follow`,
   `--level warn|error` filter on logfmt `level=`), every line through `redactText` from `@maocode/memory/redaction`;
   `mao logs <process>` → same as `mao processes logs <process>` (delegates to `processes.logs`/`processes.follow`).
   No daemon slot → message with recovery: "No shared server for this home: `mao server status`; `mao serve` logs to
   its terminal."

## 3. Chunks and order

Phase 1: **A** alone (contracts + fan-out). Phase 2 after A lands on main@origin: **B1, B2, C, D, E** in parallel
(disjoint files). Lead integrates `pnpm-lock.yaml` (regenerate with `pnpm install --offline`, never hand-merge).

### Chunk A — `plugins/activity` (executor 1)

Files (all new): `plugins/activity/{package.json,README.md,features.json}`, `src/{contracts.ts,plugin.ts,index.ts,
exposures.ts,since.ts}`, `test/{package.json,activity.test.ts}`. Copy structure from `plugins/leftovers/*`.

1. `package.json`: name `@maocode/activity`, exports `.`, `./contracts`, `./exposures`; deps kernel + effect (catalog).
   `test/package.json` like `plugins/leftovers/test/package.json`. Run `pnpm install --offline` in the workspace root.
2. Write `test/activity.test.ts` FIRST (fails: module missing → `pnpm exec vitest run plugins/activity/test/activity.test.ts`
   errors). Fixture plugins contribute `activityScan` impls for kinds `fix-a`, `fix-b` (rows with distinct `at`),
   `fix-boom` (fails with `ActivityFailure`). Cases:
   1. merges two kinds newest first and cuts to `limit`;
   2. a configured kind with no owner → `unavailable` with a hint naming the kind; `fix-boom` → `failed`, others still listed;
   3. `since: '1h'` with `TestClock.adjust` drops older rows; `level: 'error'` keeps only errors; `thread` filter;
   4. **denial test**: `Effect.provideService(CallerGrant, new Set(['activity.list', 'runs.list']))` → kind `session`
      (fixture owner, read `server.history`) reports `withheld`, 0 rows, and its scan was never invoked (Ref counter = 0);
      a fixture kind absent from `activityKindReads` is `withheld` too; without a grant both are `ok`;
   5. input validation: `since: '2x'` and `limit: 0` fail at the boundary (`InvalidInput`).
   Use `makeKernel` + `definePlugin` as in `plugins/leftovers/test/leftovers.test.ts:1-60`; `CallerGrant` usage as in
   `plugins/runs/test/start-grant.test.ts:119`.
3. `src/contracts.ts`: `ActivityLevel`, `ActivityEntry`, `KindState`, `KindReport`, `ActivityFailure`
   (`Schema.TaggedError` with `message`, `hint`), `activityKindReads` (record above), `defaultActivityKinds = ['run',
   'decision','trace','health','trigger','plugin','session']`, `activityScan` (internal query; input `{ kind, since:
   NullOr(Int), limit: Int }`), `activityList` (§2.5). Descriptions: list says "Read-only. Kinds you may not read are
   reported withheld."
4. `src/since.ts`: `parseSince(text) → millis` (`m`=60 000, `h`=3 600 000, `d`=86 400 000); the Schema pattern already
   rejects bad input.
5. `src/plugin.ts`: `activityPlugin(options: { kinds?: string[] })` modeled on `leftoversPlugin` (`readKind` with
   `ResolutionError` `MissingImpl` → unavailable, other errors → failed) plus the `CallerGrant` check (§2.3) before
   invoke; span `activity list` with attribute `kinds` (count only).
6. `src/exposures.ts`: `activityExposureEntries` (`activity.list` Tool, `cli: { path: ['activity'] }`, Text render:
   `{at|time} {level|pad:6}{kind|pad:10}{title}` then `  {detail}` / `  → {inspect}` in `[[ ]]`; second block `each:
   'kinds'` printing only non-ok states; `activity.scan` Internal) and `activityPanel` (`_tag: 'PanelKind', plugin:
   'activity', id: 'activity', title: 'Activity', icon: 'clock', multiple: true, source: { _tag: 'Module', path:
   'activity.js' }`).
7. README (what/config/kinds table/retention table from §1) and `features.json` copied in shape from leftovers.
8. Check: `pnpm exec vitest run plugins/activity/test/activity.test.ts` → all pass; `node --run typecheck`;
   `node --run lint:cycles`.

### Chunk B1 — runs + triggers adapters (executor 2)

1. `plugins/runs/src/activity.ts` (new): kind `run`: `runs.list({ limit, ... })`, keep `updatedAt >= since`; `level`
   = `failed`→error, `cancelled`/`waiting` with `pendingApproval`→warn, else info; title `"<kind> <state>"`
   (`agent turn failed`), detail = `reason`, `thread = threadId`, inspect `mao runs inspect <runId>`. Export
   `runActivity = [whenLoaded(contribute(activityScan).impl({ name: 'runs', match: { keys: ['run'] }, run: scan }))]`.
   Register next to `runLeftovers` in `plugins/runs/src/runs-plugin.ts`; add `@maocode/activity` to `plugins/runs/package.json`.
2. `plugins/triggers/src/activity.ts`: kind `trigger` from `triggers.history({ limit })`; `failed`/`rejected`→error,
   `rateLimited`/`loop`/`skipped`→warn; inspect `mao triggers history --id <id>`. Register in `plugins/triggers/src/plugin.ts`.
3. Tests (failing first: import of `../src/activity.ts` fails): `plugins/runs/test/activity.test.ts`,
   `plugins/triggers/test/activity.test.ts` — load owner + `activityPlugin`, create one failed + one ok row, assert
   `activity.list({ kinds: ['run'] })` levels/titles/inspect and that `since` excludes an old row (TestClock).
4. Check: both test files pass; `node --run lint:cycles` (activity must not import runs).

### Chunk B2 — observability + server-clients adapters (executor 3)

1. `plugins/observability/src/activity.ts`: kinds `decision` (`decisions.recent`; deny→warn, ask/defer→info, Allow
   with `approvedBy`→info "approved by X"; inspect `mao decisions` (command-table.ts:344)), `health` (`health.list`; failing→error, recovered→info; detail = hint), `trace`
   (`traces.list({ since, errors: true, limit })`; error level; inspect `mao traces get <traceId>`). Register each in
   its own plugin file: `decisions-plugin.ts`, `health-plugin.ts`, `tracing-plugin.ts`. Dep in package.json.
2. `plugins/server-clients/src/activity.ts`: kind `session` from `server.history({ limit })`, info, title
   `"<participant> connected via <transport>"` (enumerate fields from `HistorySession`), inspect `mao server history`.
   Register in `plugins/server-clients/src/plugin.ts`.
3. Tests in `plugins/observability/test/activity.test.ts`, `plugins/server-clients/test/activity.test.ts`; the
   server-clients one repeats the denial case through the real adapter (grant without `server.history` → `withheld`).
4. Check: both test files pass; `node --run lint:cycles`.

### Chunk C — runtime built-in, plugin kind, exposure group (executor 4)

1. `packages/runtime/src/activity-builtin.ts` (new) modeled on `leftovers-builtin.ts`: config `{ kinds?: string[] }`,
   `enabledByDefault: true`, wires `exposeTools`, `serveUiFolder` + `contributeUi({ entries: [activityPanel] })`, and
   contributes kind `plugin` itself (runtime owns plugin-host): `plugins.history` → `rejected`/`reverted`→warn, else
   info, title `"<manifest> <status>"`, inspect `mao plugins history`. Register in `packages/runtime/src/builtins.ts`
   next to `leftoversBuiltin()` (line ~502).
2. `packages/runtime/src/exposure.ts`: add `'activity.list'` to `clientOperations` beside `'health.list'` (≈L96) with a
   comment "Each kind is re-checked against the caller's grant (rule 11)". Own commit.
3. Tests: `packages/runtime/test/activity-builtin.test.ts` (copy `leftovers-builtin.test.ts`): `activity.list` reachable,
   `plugin` kind lists a fixture history row; exposure pin: `assert.include(clientOperations, 'activity.list')` and
   `assert.notInclude([...adminOperations, ...guestOperations], 'activity.scan')`.
4. Recorded CLI output: `MAOCODE_SCREENSHOTS=1` refresh → `apps/cli/artifacts/activity.txt` (see how
   `leftovers.txt` is produced: `grep -rn "leftovers.txt" apps/cli`).
5. Check: test passes; `node --run typecheck`.

### Chunk D — web panel module (executor 5)

1. `plugins/activity/ui/activity.js` (new), shape of `plugins/leftovers/ui/leftovers.js` (`export default api => …`,
   Schema decode of the `activity.list` output, `api.defineMessageUnion`). State per panel instance: filters
   (kinds, level, since), entries, kind reports. Rows per §2.7; `withheld`/`failed`/`unavailable` kinds render as one
   line each with their message (never an empty list). Styling: tokens only, per `apps/web/README.md#styling-a-view`.
2. Test `plugins/activity/test/ui.test.ts` (failing first: file missing): load module through `uiModule` like
   `leftovers.test.ts` does; **two panel instances**: change level filter in one, assert the other keeps `level` unset
   (AGENTS writing-plugins rule 7).
3. Screenshots desktop + 390 px phone into `plugins/activity/artifacts/` via the `verify-maocode` skill.
4. Check: `pnpm exec vitest run plugins/activity/test/ui.test.ts`.

### Chunk E — `mao logs` (executor 6)

1. `apps/cli/src/commands/logs.ts` (new): `logs({ process?, lines, follow, level, target })`. With `process` → call
   `processes.logs`/`processes.follow` exactly like `commands/processes.ts:logs`. Without → resolve slot via
   `slotPaths` (`shared-server/slot.ts:42`), read the last `lines` lines of `log`; `follow` polls file size with a
   configurable `Schedule.spaced` (default 500 ms); filter `level=` ≥ wanted; `redactText(line).text` on every line.
2. `apps/cli/src/cli.ts`: `Command.make('logs')` next to `processes` (≈L964) and in the table at ≈L2246; flags
   `--lines`, `-f/--follow`, `--level`, optional positional `process`. `apps/cli/src/command-table.ts`: entry `path:
   'logs'`, `target: ops('processes.logs', 'processes.follow')`, summary "Diagnostic logs: the shared server's
   server.log, or a process's output with a name."
3. Test `apps/cli/test/logs.test.ts` (failing first): temp home with a slot dir and a `server.log` holding 3 lines
   incl. `level=ERROR` and a fake `sk-…` key: default prints the tail with `[REDACTED:…]`; `--level error` prints one
   line; missing slot prints the recovery hint and exits 0. Follow covered by TestClock, no sleeps.
4. Check: `pnpm exec vitest run apps/cli/test/logs.test.ts`; `node --run test -- apps/cli/test/remote-coverage.test.ts`
   ⚠ (the coverage test lists command-table entries; update it if it fails on the new path).

## 4. Do not touch

`apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`, every `plans/*`
(lead updates plans 13/17), `pnpm-lock.yaml` merges (lead), and any other chunk's files listed above.

## 5. Done criteria (lead, after integration)

1. `pnpm exec vitest run plugins/activity plugins/runs/test/activity.test.ts plugins/triggers/test/activity.test.ts plugins/observability/test/activity.test.ts plugins/server-clients/test/activity.test.ts packages/runtime/test/activity-builtin.test.ts apps/cli/test/logs.test.ts` → all pass.
2. `node --run typecheck`, `node --run lint`, `node --run lint:cycles`, `node --run lint:unused` → exit 0.
3. Scratch instance: `mao activity --since 2h` lists runs and plugin rows with `→ mao runs inspect …`; `mao activity
   --json` decodes; `mao logs` prints redacted daemon tail or the hint.

## 6. Traps

1. `node --run`, not `pnpm run`; arguments only after `--`.
2. 2 s default test timeout; drive `since`/follow with `TestClock`, never sleep. Load-induced timeouts: rerun alone.
3. New workspace package: run `pnpm install --offline` in your own workspace or imports of `@maocode/activity` fail.
4. Never spread source rows into `ActivityEntry`; enumerate fields (global rule 10). Truncate title/detail.
5. `lint:cycles`: `@maocode/activity` must import nothing but kernel + effect.
6. Do not register a second `impl` for an existing kind key: two `impl` on one key is a kernel error.

## 7. Questions for the lead/user

1. Q1 `mao activity --follow` and the agent "what failed in the last hour" both work with v1 (`activity.list` is an
   agent tool + MCP tool via exposure). Ship follow (§2.6) now or after v1 is used?
2. Q2 Config writes and `events.recent` have no durable history. Add a bounded `config_changes` table to the config
   plugin (opt-in, its own plan) so config changes appear, or leave them out?
3. Q3 Per-turn tokens/cost need a `usage.entries` read on the usage store (exists as rows, no query). Add it (B2-sized
   chunk) so `run` rows of kind `agent.turn` show tokens and cost?
4. Q4 Default visibility of `decision` and `trace` kinds to non-admin `@default` callers: they include other
   participants' operations. Keep them `@default` (as `decisions.recent`/`traces.list` are today) or move both kinds
   behind `@admin`?

## Lead decisions 2026-11-26 15:55

1. `mao activity -f` (follow by polling `activity.list` with a cursor) is in v1, in chunk E with `mao logs`.
2. Config changes: a bounded config-change history table in the config plugin (on by default, newest 500 rows, who/when/key/layer, never values of secret-like keys), plus its activity adapter (chunk B3, after A).
3. Add `usage.entries` (bounded per-turn usage rows read) so agent-turn entries show tokens and cost (chunk B3).
4. Decisions and traces: a non-admin caller sees only entries whose participant is itself (or acts on its behalf); other participants' entries need @admin (rule 11). Denial test for both.
