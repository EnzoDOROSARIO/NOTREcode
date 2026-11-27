> Status (2026-11-27): **Landed with scope limits**. A/B (declared requirements and host checks), C (Vision): rxonuwml, vnmnuqxm; remote placement is not implemented.

# manifest — dependency versions, resources and placement checked before a plugin starts (VISION 1.15, plans/14 K4)

Base: `main@origin` = `4f077d28`. Workspace: `node tooling/agent-workspace/main.ts manifest` → `/Users/astahmer/dev/maocode-threads/agent-manifest`.

## 1. Goal and evidence

Permissions are enforced (`checkGrant`, `plugins/plugin-manager/src/manager.ts:627`). Dependencies are presence-only
(`missingOf`, manager.ts:205: `requires.plugins` ids enabled? `requires.operations` registered?), checked at
install/enable/disable/remove. No versions, no resources, no placement. Measured on main (decode with
`onExcessProperty: 'error'`, as `Sources.decodeManifest` does, sources.ts:152):

```
{requires:{plugins:['threads']}}                    → Success
{requires:{plugins:[{id:'threads',version:'^0.1'}]}} → Failure Expected string at requires.plugins[0]
{requires:{maocode:'^1'}}                           → Failure Expected no excess property at requires.maocode
{requires:{resources:{binaries:['git']}}}           → Failure Expected no excess property at requires.resources
{placement:'worker'}                                → Failure Expected no excess property at placement
```

No semver code is imported anywhere (`semver@7.8.6` is only transitive, no `@types/semver`). All packages are `0.0.0`.
Built-in plugin versions are `0.1.0`/`1.0.0`.

Design (all checks run in plugin-manager at install / enable / update / list / info; the kernel, boot and every
invocation are untouched, so the fast path is unchanged):

1. `requires.plugins` items: a string (any version, as today) **or** `{ id, version: "<range>" }`.
2. `requires.maocode: "<range>"` against `pluginApiVersion = '1.0.0'` (new constant, `@maocode/runtime`): the version
   of the plugin API (kernel + runtime contracts) a plugin is written against.
3. `requires.resources: { binaries?: [name], env?: [VAR_NAME], memoryMb?: int }`: binary on `PATH`, env var set and
   non-empty (value never read into output), machine total memory ≥ need.
4. `placement: 'local' | 'worker' | 'remote'` (default local): recorded in the lockfile and shown; only the local
   loader exists (K6), so non-local gets a diagnostic line, not a refusal.
5. Every unmet item lands in ONE `PluginRequirementsMissing` (existing error) with a `fix` each, before any file is
   written. `Requirement` gains optional `wanted` / `found`.

Adopt/port/build: **build** a ~70-line range matcher (subset of npm ranges). Adopting `semver` needs `semver` +
`@types/semver`, a lockfile change and a CJS import in a package that must run on workerd; the subset we need is
small and fully table-tested.

## 2. Files NOT to touch

Other session: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`.
Other wave-5 tasks: `docs/reference/**` (lead regenerates once after merging all tasks), `VISION.md`,
`plugins/plugin-manager/test/grants.system.test.ts` (browser task lists plugin-manager/grants), `packages/kernel/**`.
`plans/14-gap-audit.md`: only the two rows in step C2.

## 3. Chunks

One executor, sequential: **A → B → C** (B imports A's exports; C documents B). A alone is ~1 h, B ~2 h.
Commit A, B, C as three revisions (`feat(runtime): …`, `feat(plugin-manager): …`, `docs: …`).

### Chunk A — runtime schema, range matcher, host memory

**A1. Failing test first: `packages/runtime/test/version-range.test.ts`** (new). `it.effect` not needed: plain `it`.
Table `[version, range, expected]`, assert `satisfiesRange({ version, range })` for each, plus `isVersionRange`:

```
1.2.3  1.2.3        true  | 1.2.4  1.2.3        false | 1.2.9  1.2      true  | 1.3.0  1.2      false
1.9.0  1            true  | 2.0.0  1            false | 1.4.0  ^1.2.3   true  | 2.0.0  ^1.2.3   false
1.2.2  ^1.2.3       false | 0.1.9  ^0.1.2       true  | 0.2.0  ^0.1.2   false | 0.0.3  ^0.0.3   true
0.0.4  ^0.0.3       false | 1.2.9  ~1.2.3       true  | 1.3.0  ~1.2.3   false | 1.9.0  ~1       true
2.0.0  >=1.2.0      true  | 1.1.9  >=1.2.0      false | 1.9.9  <2       true  | 2.0.0  <2       false
2.5.0  >1.2         true  | 1.2.9  >1.2        false | 1.2.9  <=1.2    true  | 1.3.0  <=1.2    false
1.5.0  >=1.2 <2     true  | 2.1.0  >=1.2 <2     false | 3.1.0  ^1 || ^3  true | 2.1.0  ^1 || ^3  false
9.9.9  *            true  | 9.9.9  ''           true  | 1.2.x  -> (range) 1.2.x matches 1.2.7 true
2.0.0-beta.1  ^1    false | 2.0.0-beta.1 >=2.0.0-beta.0 true | 1.0.0 >= 1.0.0 (space after op) true
```
`isVersionRange`: valid for every range above; invalid for `'1.2.3 - 2.0.0'`, `'abc'`, `'^'`, `'1.2.3.4'`.
`satisfiesRange` with an unparseable version (`'next'`) → false.
Before: `pnpm exec vitest run packages/runtime/test/version-range.test.ts` → fails (module missing).

**A2. `packages/runtime/src/version-range.ts`** (new). Arrow functions, no classes, no `as`:

1. `Version = readonly [major, minor, patch, pre]` (`pre` `''` = release). `parseVersion(text)`: regex
   `/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/`.
2. `compare(a, b)`: numeric on the three, then release > any prerelease, prereleases compared as strings
   (documented simplification).
3. Partial `/^(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?$/`; wildcard → undefined.
4. Desugar each token `op partial` (op ∈ `'' = ^ ~ > >= < <=`) to comparators `{ op: '>=' | '>' | '<' | '<=' | '=', v }`;
   upper bounds carry pre `'0'` (`<2.0.0-0`) so `2.0.0-beta` is outside `^1`:
   - major wildcard → `[]` (any). `''`/`=`: full → `= v`; `M` → `>=M.0.0 <M+1.0.0-0`; `M.m` → `>=M.m.0 <M.m+1.0-0`.
   - `^`: lower `M.(m??0).(p??0)-pre`; upper `M>0 || m===undefined` → `M+1.0.0-0`; else `m>0 || p===undefined` →
     `0.m+1.0-0`; else `0.0.p+1-0`.
   - `~`: lower as `^`; upper `m===undefined` → `M+1.0.0-0`, else `M.m+1.0-0`.
   - `>=`/`<`: fill missing parts with 0. `>` with a partial → `>=` bump; `<=` with a partial → `<` bump, where bump
     of `M` = `M+1.0.0-0`, of `M.m` = `M.m+1.0-0`. Full versions keep the op.
5. Range text: replace `/([<>=~^]+)\s+/g` with `'$1'`, split on `||`, each set split on whitespace (empty set = any).
   Any token that does not parse → the range is invalid.
6. Exports (only these): `isVersionRange(text): boolean`, `satisfiesRange(options: { version: string; range: string }): boolean`
   (true when some set has every comparator hold).
Check: A1 test passes.

**A3. Failing test: `packages/runtime/test/manifest.test.ts`** (new): decode with
`Schema.decodeUnknownExit(PluginManifest)(value, { onExcessProperty: 'error' })`:
1. accepts: `requires.plugins: ['threads', { id: 'greeter', version: '^1.2' }]`, `requires.maocode: '^1'`,
   `requires.resources: { binaries: ['git'], env: ['GITHUB_TOKEN'], memoryMb: 512 }`, `placement: 'worker'`;
2. rejects: `{ id: 'g', version: 'abc' }` (message names the range), `requires.maocode: 'nope'`, `env: ['lower-case-bad']`
   (pattern `^[A-Za-z_][A-Za-z0-9_]*$`), `memoryMb: 0` and `1.5`, `placement: 'cloud'`;
3. `requiredPlugins(manifest)` returns `[{ id: 'threads', range: undefined }, { id: 'greeter', range: '^1.2' }]`.
Before: fails (decode errors / missing export).

**A4. `packages/runtime/src/manifest.ts`**:
```diff
+import { isVersionRange } from './version-range.ts'
+/** The plugin API (kernel + runtime contracts) this maocode provides; a manifest pins it with `requires.maocode`. */
+export const pluginApiVersion = '1.0.0'
+const VersionRange = Schema.String.check(Schema.makeFilter(isVersionRange, { message: 'a version range: 1.2.3, ^1.2, ~1.2, >=1 <2, ^1 || ^2, *' }))
+export const PluginPlacement = Schema.Literals(['local', 'worker', 'remote'])
+export const PluginResources = Schema.Struct({ binaries?: Array(NonEmptyString), env?: Array(String.check(isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/))), memoryMb?: Int.check(isGreaterThan(0)) })
   requires: Schema.optionalKey(Schema.Struct({
-      plugins: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
+      plugins: Schema.optionalKey(Schema.Array(Schema.Union([Schema.NonEmptyString, Schema.Struct({ id: Schema.NonEmptyString, version: VersionRange })]))),
       operations: …,
+      maocode: Schema.optionalKey(VersionRange),
+      resources: Schema.optionalKey(PluginResources),
   })),
+  /** Where it runs. Only `local` has a loader today (plans/14 K6); `worker` and `remote` are recorded and shown. */
+  placement: Schema.optionalKey(PluginPlacement),
+/** `requires.plugins` as `{ id, range }`; a bare id has no range. */
+export const requiredPlugins = (manifest: Pick<PluginManifest, 'requires'>) => …
```
Verify the filter API name against `~/.references/effect-4.1.0/packages/effect/src/Schema.ts` (`makeFilter` /
`isPattern` / `isGreaterThan` / `Schema.Int`) before writing; use what exists. Export `pluginApiVersion`,
`PluginPlacement`, `requiredPlugins`, `satisfiesRange` from `packages/runtime/src/index.ts:14` line.
Check: A3 passes; `node --run typecheck` now FAILS at the `.includes(...)` call sites below — that is expected.

**A5. Fix every `requires.plugins` reader to go through `requiredPlugins`** (typecheck lists them):
`plugins/plugin-manager/src/manager.ts:207, 341, 446, 803`, `plugins/plugin-manager/src/conformance.ts:45`,
`packages/conformance/test/builtins.system.test.ts:79`. E.g. `requiredPlugins(other.manifest).some(each => each.id === known.id)`.
manager.ts:341 (`info.requires`) renders `id` or `id@range`. Check: `node --run typecheck` → 0 errors.

**A6. Host total memory.** `packages/host/src/contracts.ts` `HostShape`: add
`/** Physical memory of the machine in bytes; 0 off Node (unknown). */ readonly totalMemory: Effect.Effect<number>`.
`packages/host/src/node.ts`: `import { networkInterfaces, totalmem } from 'node:os'` and
`totalMemory: Effect.sync(() => { try { return totalmem() } catch { return 0 } })`. Update the comment of the
`node:os` line in `packages/transport/test/no-node-imports.test.ts:10` to name `totalMemory` too.
Test in `packages/host/test/host.test.ts`: `assert.isAbove(yield* nodeHost.totalMemory, 0)`.
Before: typecheck error (property missing). Check: `pnpm exec vitest run packages/host/test packages/transport/test/no-node-imports.test.ts packages/runtime/test/version-range.test.ts packages/runtime/test/manifest.test.ts`.

### Chunk B — plugin-manager enforces versions, runtime API, resources; records placement

**B1. Contracts** `plugins/plugin-manager/src/contracts.ts`:
```diff
 export const Requirement = Schema.Struct({
-  kind: Schema.Literals(['plugin', 'operation']),
+  kind: Schema.Literals(['plugin', 'operation', 'runtime', 'resource']),
   id: Schema.String,
+  /** What the manifest asks for: a version range, `on PATH`, `set`, `512 MB`. */
+  wanted: Schema.optionalKey(Schema.String),
+  /** What this installation has: the installed version, `missing`, `not set`, `256 MB`. */
+  found: Schema.optionalKey(Schema.String),
   fix: Schema.String,
 })
```
`LockEntry` (:36): `placement: Schema.optionalKey(PluginPlacement)` (written only when not `local`).
`PluginSummary` (:82): `placement: PluginPlacement`. Keep an unranged missing plugin exactly
`{ kind, id, fix }` (manager.test.ts:213 asserts it with deepStrictEqual).

**B2. Test harness** `plugins/plugin-manager/test/harness.ts`:
1. `session` takes `env?: Readonly<Record<string, string>>`, merged into `ConfigProvider.fromEnv({ env: { MAOCODE_HOME, ...options.env } })`.
2. New `writeFixture({ directory, id, version, manifest })`: writes `maocode.plugin.json` =
   `{ id, version, entry: 'src/plugin.ts', capabilities: { operations: [`${id}.ping`] }, ...manifest }` and
   `src/plugin.ts` serving query `${id}.ping` (input `Schema.Struct({})`, output `Schema.String`, returns `id`) with
   only `@maocode/kernel` + `effect` imports (no PluginControl).

**B3. Failing tests: `plugins/plugin-manager/test/requirements.test.ts`** (new; `it.live(…, boots)` with
`const boots = 30_000 // boots a runtime and imports plugin files`; install fixtures with `grant: ['trusted']` so no
isolated child is spawned). Two tests, each ONE session where possible:

1. `versions: a dependency outside its range or a newer plugin API is refused before anything is written`:
   - `writeGreeter({ version: '1.0.0' })`, install it. `writeFixture({ id: 'fan', manifest: { requires: { plugins: [{ id: 'greeter', version: '^2.0.0' }] } } })`.
   - install fan → `PluginRequirementsMissing`, `missing` deep-equals
     `[{ kind: 'plugin', id: 'greeter', wanted: '^2.0.0', found: '1.0.0', fix: <includes 'mao plugins update greeter'> }]`;
     `Lockfile` on disk has no `fan`; `registered` lacks `fan.ping`.
   - rewrite greeter with `version: '2.0.0'`, `pluginsUpdate { id: 'greeter' }`, install fan → succeeds, `fan.ping` answers.
   - rewrite greeter `version: '3.0.0'`, `pluginsUpdate { id: 'greeter' }` → `PluginRequirementsMissing` naming
     `fan` (its `fix` says update fan or keep greeter); greeter still serves 2.0.0 (`pluginsInfo` version).
   - `writeFixture({ id: 'future', manifest: { requires: { maocode: '^99' } } })` install → missing
     `[{ kind: 'runtime', id: 'maocode', wanted: '^99', found: pluginApiVersion, fix }]`; `requires: { maocode: '^1' }` installs.
   - `pluginsDisable { id: 'greeter' }` → refused naming fan (existing dependents path still works with ranged items).
2. `resources: binaries, env vars and memory are checked at install and enable with one report`
   (`session({ env: { PATH: <scratch>/bin } })`):
   - fixture `tooling` with `requires.resources: { binaries: ['mao-fake-tool'], env: ['MAO_FAKE_KEY'], memoryMb: 1 }`,
     `placement: 'worker'`. Install → missing has exactly ids `binary:mao-fake-tool` (wanted `on PATH`, found
     `missing`) and `env:MAO_FAKE_KEY` (found `not set`), no memory item; `fix` texts non-empty.
   - create `<scratch>/bin/mao-fake-tool` (write + `fs.chmod(…, 0o755)`); new session with
     `env: { PATH: <bin>, MAO_FAKE_KEY: 'sekrit-value' }` → install succeeds; no error/summary JSON contains `sekrit-value`.
   - `pluginsInfo { id: 'tooling' }`: `placement === 'worker'`, `lock.placement === 'worker'`, `diagnostics` has a line
     containing `placement worker` and `runs local`; `pluginsList` greeter `placement === 'local'`.
   - fixture `huge` with `memoryMb: 100_000_000` → missing `[{ kind: 'resource', id: 'memory', wanted: '100000000 MB', found: '<n> MB', fix }]`.
   - `pluginsInstall { enable: false }` of `huge` succeeds (checks only gate enabling); `pluginsEnable { id: 'huge' }` →
     same refusal; `pluginsList` shows `huge` disabled with `missing: []` (as today for disabled).
Before: `pnpm exec vitest run plugins/plugin-manager/test/requirements.test.ts` → both fail (fan installs; tooling installs).

**B4. `plugins/plugin-manager/src/manager.ts`** — make B3 pass:
1. `versionOf(collected, known)`: `known.lock?.version ?? known.manifest.version ?? collected.generation.plugins.find(p => known.members.includes(p.id))?.version`.
2. In `missingOf` (:205): iterate `requiredPlugins(known.manifest)`; not enabled → today's item (unchanged shape);
   enabled with `range` and version unknown or `!satisfiesRange` → `{ kind: 'plugin', id, wanted: range, found: version ?? 'unknown', fix: `update it: mao plugins update ${id} (or install a version matching ${range})` }`
   (built-in: `fix: 'this maocode ships ${id} ${found}; update maocode or ask the author of ${known.id} to widen the range'`).
   `requires.maocode` unmet → `{ kind: 'runtime', id: 'maocode', wanted, found: pluginApiVersion, fix: 'update maocode, or install a release of ${known.id} written for plugin API ${pluginApiVersion}' }`.
3. New `resourcesMissing(manifest)` Effect (`Effect.fn('plugin resources check')`): PATH from
   `Config.option(Config.String('PATH'))`, split on `host.platform === 'win32' ? ';' : ':'`; a binary is present when
   `fs.exists(path.join(dir, name))` for some dir (an absolute name: `fs.exists(name)`), errors → false. Env:
   `Config.option(Config.String(name))`, set when `Some` and non-empty; never put the value anywhere. Memory:
   `(yield* Host).totalMemory`; skip when 0; else MB = `Math.floor(bytes / 1048576)`, unmet when `< memoryMb`.
   Fixes: binary `install ${name} and put it on the PATH maocode starts with`; env `set ${name} in the environment maocode starts from (or in the shell that runs mao serve)`;
   memory `run it on a machine with at least ${need} MB, or ask its author to lower requires.resources.memoryMb`.
4. `unmet(collected, known, enabledIds)` = `missingOf` ++ `resourcesMissing`, an Effect. Use it in `setEnabled`
   (:435), `install` (:686) and `summarize` (:294, only when `known.configured`). Keep the single
   `PluginRequirementsMissing` with `hint` = fixes joined; message `${id} needs ${items}` where an item is `id wanted`
   when `wanted` is set.
5. `update` (:737): for each result with `changed`, when the plugin is configured: (a) its new manifest through
   `unmet` (build a `Known` from the staged manifest like install :688) → refuse; (b) dependents: configured known
   whose `requiredPlugins` names it with a range the new `staged.entry.version` fails → refuse with
   `{ kind: 'plugin', id: dependent.id, wanted: range, found: newVersion, fix: `update ${dependent.id} first, or keep ${id} at ${oldVersion}` }`.
   Refuse BEFORE `place` (:762), so nothing is written.
6. `stage` (:543): `...(manifest.placement === undefined || manifest.placement === 'local' ? {} : { placement: manifest.placement })`.
   `summarize`: `placement: known.lock?.placement ?? known.manifest.placement ?? 'local'`; when not local and status is
   `enabled`, add diagnostic `declares placement ${p}; this maocode runs it local (no ${p} loader yet: plans/14 K6)`.
Check: `pnpm exec vitest run plugins/plugin-manager/test/requirements.test.ts plugins/plugin-manager/test/manager.test.ts` → all pass.

**B5. CLI rendering.** `mao plugins enable/install` print `PluginRequirementsMissing` — find the renderer with
`ast-outline grep PluginRequirementsMissing apps/cli/src` and print `wanted`/`found` when present
(`greeter: wants ^2.0.0, found 1.0.0 → fix`). If the CLI prints `message` + `hint` generically, change nothing.
Check: `pnpm exec vitest related apps/cli/src/<changed file> --run`.

### Chunk C — docs and gap rows

**C1.** `plugins/plugin-manager/README.md` §Manifest (≈:103): example gains
`"requires": { "plugins": ["threads", { "id": "greeter", "version": "^1.2" }], "maocode": "^1", "resources": { "binaries": ["git"], "env": ["GITHUB_TOKEN"], "memoryMb": 512 } }, "placement": "local"`
and a numbered list: when each is checked (install/enable/update/list), the refusal shape, ranges supported
(npm subset, no hyphen ranges, prereleases compared as strings), placement only recorded. Same short section in
`docs/guide/plugin-author.md` §1 and the `PluginManifest` row of `packages/runtime/README.md:28`; `packages/kernel/README.md:250`
"There is no plugin manifest, dependency graph…" → say the plugin manager checks the manifest before a generation is built.
**C2.** `plans/14-gap-audit.md` K4 row (:73) → `partial`: manifest declares dependencies with ranges, plugin-API
range, resources, placement, capabilities; checked by plugin-manager before activation; runtime and reload strategy and
non-local loaders remain (K6). Row 1.15 (:553) → `✓ … (placement recorded; worker/remote loaders are K6)`.
Check: `node docs/src/main.ts check` — if it reports only `docs/reference` staleness, leave it (lead regenerates).

## 4. Traps

1. `node --run <script>`, never `pnpm run` in a loop; args only after `--`.
2. Default test timeout is 2 s; plugin-manager tests boot a runtime: pass `boots` (30 s) with the reason. Under load a
   boot test can time out: rerun that file alone before debugging.
3. `Config` inside an operation impl must see the session's `ConfigProvider` (precedent: `plugins/config/src/plugin.ts:96`).
   If B3's env case still says `not set` with the env passed, capture the provider in `makeManager`
   (`const provider = yield* ConfigProvider.ConfigProvider`) and `Effect.provideService(ConfigProvider.ConfigProvider, provider)` in `resourcesMissing`.
4. `manager.test.ts:213` deep-equals the old unranged requirement: do not add `wanted`/`found` keys there.
5. knip: export only what another file imports (`isVersionRange` is used by manifest.ts only → not from index).
6. No `node:*` imports outside `packages/host/src/node.ts`; no `globalThis.process` outside it.
7. Lint ratchet: never raise caps. No `as` casts; arrow functions; `Boolean(x)` over `!!x`.
8. `writeGreeter` writes into the same source dir; `pluginsUpdate` re-stages from `entry.source`, so rewriting the
   directory then updating is how the version changes.

## 5. Done criteria (run once, at the end, in the agent workspace)

```
pnpm exec vitest run packages/runtime/test/version-range.test.ts packages/runtime/test/manifest.test.ts packages/host/test  → all pass
pnpm exec vitest run plugins/plugin-manager/test/requirements.test.ts plugins/plugin-manager/test/manager.test.ts plugins/plugin-manager/test/conformance.test.ts → all pass
pnpm exec vitest run packages/transport/test/no-node-imports.test.ts → pass
node --run typecheck → 0 errors
node --run lint → exit 0 (ratchet, cycles, knip caps)
node --run fmt:check → exit 0 (run `node --run fmt` first)
node --run test:unit → only failures that also fail on main@origin (list them)
```
Report: `Verified: <cmd> → <result>` per line, plus the A1/B3 "before" failure output (one line each).
