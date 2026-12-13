# Composition: a small CLI core that assembles plugins from a distribution

The agreed plan (`.tmp/plans/composition.md` at `main@origin` `1bb2820e`), plus the inventory chunk 1 asked for: the
`## Measured inventory` section at the end is this checkout's measurement, and the rules it applies live in
`tooling/composition/imports.ts`. The body below is the plan as agreed.

## Context and goal
Make the CLI a small composition host, not the owner of a closed universe of plugins. Preserve the current release and its performance; distinguish package dependencies, code bundled, code loaded, and services actually started. Main’s `apps/cli/src/main.ts` eagerly imports host process naming and version, uses a version fast path, and dynamically imports start, supervisor, and boot-failure paths. `apps/cli/package.json` declares many built-ins; `packages/runtime/package.json` declares the built-in universe and kernel-test as a dev dependency. The existing runtime registry is the composition root, not proof that all plugins start on every command. The prior forge study identifies boot work, rather than bundle bytes alone, as dominant. Independence audit reports no cross-plugin src imports.

## Split assessment
These are candidate boundaries, not a claim every listed package currently conflates all these concerns; verify concrete operations and existing contracts before moving code. Only split in response to a real alternate implementation.

| Domain | Candidate port and adapters; plausible alternative provider | Cost | Now? |
|---|---|---|---|
| Storage | storage transaction/query contract + sqlite adapter; enterprise PostgreSQL or in-memory test provider | High: migrations, transactions, concurrency and durability semantics | Yes: define semantics first; implement second adapter only with user |
| Secrets | secret store/vault port + OS/vault adapters; enterprise external secrets manager | Medium: authorization, rotation and redaction | Yes when external vault integration is funded; preserve current separation between secret-stores and secret-vaults |
| Transport | session/message transport port + local and remote carriers; deployment provider building custom network | High: delivery, ordering, auth and lifecycle | No speculative split; carrier-lan and carrier-iroh already exist; check whether a port is missing |
| Agent runtimes | runtime execution/session port + provider adapters; team using alternate CLI or hosted agent | Medium/high: streaming, cancellation, capabilities | Yes if existing package hardcodes providers; validate with two real adapters |
| AI accounts | credential/account contract + provider auth implementations; provider vendor | Medium: auth lifecycle, token handling | Defer until alternate provider cannot register independently |
| Threads | thread persistence port + local backend; hosted collaboration provider | High: ordering and consistency, migrations | Defer until hosted requirement |
| Web app | shell/service contracts + separately registered feature UI contributions; downstream branded distribution | High: routes, assets, compatibility | Defer pending second shell; do not split visual components merely for size |
| Observability | event/export contract + console/OTLP exporters; operator with external telemetry backend | Medium: bounded payloads and redaction | Worth evaluating existing export seam; split only if real second exporter |
| Notifications | routing policy vs OS delivery adapters; headless or mobile distributor | Low/medium | Already separate notification-routing and notification-os; preserve rather than duplicate |
| Fleet | scheduling/host discovery ports + provider adapters; private infrastructure operator | High: identity and reconciliation | Defer until another scheduler is required |

A port is versioned, owns lifecycle/errors/capabilities, and is tested with an actual alternate or minimal conforming adapter. Do not create interface plugins for concepts without a realistic second implementer. Security-sensitive ports must specify ownership, secrets and access control.

## Target
Distribution manifest is data: schema version, plugin ids, exact versions or lock references, entrypoints, dependency closure and default profile. A tiny CLI (kernel, host, cli-plugin, transport, plugin-host and their real transitive dependencies) takes an injected resolver and manifest; runtime boot becomes distribution-neutral. Release distribution embeds its manifest and lazy chunks at forge time; source checkout resolves pinned workspace plugins; third parties supply their own lock/manifest and adapters. Explicit resolution must validate identity, version and dependencies; reject missing or incompatible plugins before executing arbitrary entrypoints. No ambient plugin scan is necessary.

Today dependency declarations serve multiple purposes and must be classified, not bulk-deleted: runtime registry imports built-in implementations; CLI production commands and startup still have runtime imports, type-only imports support contracts, and test imports belong in dev dependencies/test kit. `main.ts` itself still has a dynamic processes supervisor implementation import and host process naming; moving the supervisor behind a distribution-owned loader must retain the binary's special supervisor behavior and LKG recovery. Do a file-by-file static/dynamic/type/test inventory against main before migrating; package.json alone cannot establish which purpose each declaration serves.

Maintain lazy import boundaries and the version fast path. Forge records manifest fingerprint, selected profile, dependency closure, command-to-plugin metadata and artifact hashes. F5 per-command sets select the complete transitive dependency closure, while help, unknown commands, config-selected plugins and lifecycle hooks retain correct discovery semantics; fall back to full profile when closure is unknown, never silently omit plugins. Don't import every module merely to learn command metadata. Binary size, loaded bytes, cold/warm startup, RSS and command correctness must all be compared against current release on emi; graph size alone is not a performance proof.

## Measurement status
Measured 2026-12-06 on **cachyos** (Ryzen 5 2600, Node 24.21.0, rolldown 1.3.4), not emi: emi runs one suite at a time,
so the plan's "on emi only" became "on one named Linux host, both trees there". Base and head were pinned to `main@origin`
`e0fab7c38b08`, built with identical settings (`apps/cli/build.ts --no-binaries --no-web`), and compared file by file by
`apps/cli/bench/forge-graph.ts`; method, raw tables and caveats (load average 10–18) are in
[apps/cli/bench/forge-graph.md](../../apps/cli/bench/forge-graph.md).

| measure | base | head (forge) |
| --- | ---: | ---: |
| entry chunk | 1 639 B, 6 modules | 1 639 B, 6 modules |
| entry + static imports | 1 chunk | 1 chunk |
| lazy chunks | 606 chunks, 2 477 modules | 606 chunks, 2 477 modules, 12 320.0 KiB |
| emitted bytes | 12 321.6 KiB | 12 321.6 KiB |
| `--version` / `--help` / `threads list --json` | 63.6 / 422.4 / 793.7 ms | 60.3 / 322.6 / 816.8 ms |
| peak RSS, same three | 75 / 116 / 167 MB | 73 / 117 / 167 MB |
| build, hyperfine 8 runs | 2.86 ± 0.43 s | 2.55 ± 0.26 s |

605 of 607 emitted files are identical in content (the other two differ between any two builds of one source), so the
forge changes no module of the bundle and the boot and RSS rows differ by host noise only. Per-command closures from
`forge.json`: median 19 chunks, 1 017 KiB and 2 plugin packages; p90 31 chunks, 5 packages; the largest is
`notre get-help` (128 chunks, 74 packages). No saving is claimed: nothing loads by closure yet.

The inventory numbers below (437 chunks, 1 875 modules, 8.8 MiB) are from 2026-11-28; the release has since grown to 607
chunks and 2 483 modules. Rerun `node tooling/composition/inventory.ts` rather than quoting either.

## Chunk status

| chunk | status | evidence |
| --- | --- | --- |
| 1. Inventory and guard | `DECIDED`, landed | `tooling/composition/imports.ts`, `test/boundary.test.ts` |
| 2. Manifest and resolver | `DECIDED`, landed as the distribution file | `packages/runtime/distribution.json`, `tooling/composition/distribution.ts` |
| 3. Composition migration | partly landed | distribution layering and loader tables; 19 static CLI edges remain (`allow.json`) |
| 4. Forge/F5 | partly landed | F5 boot sets earlier ([verification/bench/forge](../../verification/bench/forge/README.md)); `dist/forge.json` (`tooling/composition/forge.ts`, change `suttqqzm`); graph measured above |
| 5. Pilot adapter | `PREFERRED`, landed as a pilot (libSQL storage driver, not shipped) | `plugins/storage-libsql`, `test/libsql.test.ts`; numbers below. Which provider ships first is still acceptance 4 |

Chunk 4, what landed: the distribution manifest already rides in the bundle (`packages/runtime/src/config.ts` imports
`distribution.json`); `apps/cli/build.ts` now writes `dist/forge.json` beside it: distribution hash, profile name and
built-in ids, entry and static closure, every chunk with sha256 and plugin packages, a per-command closure for each row
of `apps/cli/src/contributed-loaders.gen.ts` (resolved by the bundler itself, `unknown` when it cannot be, never a short
list), and a fingerprint over all of it. Tests: `tooling/composition/test/forge.test.ts`,
`apps/cli/test/forge-manifest.test.ts` (a real build). Chunk 4, what is left:

1. `OPEN` check F5 against the forge. The per-command boot sets landed before this chunk: the runtime boots the built-ins
   a command's generated manifest names (`config get` 4 of 53, [verification/bench/forge/README.md](../../verification/bench/forge/README.md)).
   They are chosen from the CLI manifest, not from `forge.json`. Left: a check that every boot set is covered by its
   command's forge closure plus the runtime loader table, and that help, `plugins`, a custom profile, dynamic discovery
   and an `unknown` closure (full profile) keep their behaviour.
2. `OPEN` the compiled binary carries `forge.json` (Bun compiles `notre.mjs` only; the manifest sits beside it in `dist/`).
3. `OPEN` forge a custom distribution end to end (`--distribution <file>` through regen and build).
4. `OPEN` the regression gate: `forge-graph.ts` reports, it does not fail. The budget it would enforce is the owner's
   (acceptance 4); the table above is the recorded baseline to compare against.

Resume here: item 1 (the F5-against-forge check); item 4 waits for the owner's budget.

### Chunk 5: the pilot adapter (2026-12-06)

The consumer inventory picked storage over agent runtimes. `agent-runtimes` already registers its providers through
`protocols.ts` (Copilot, opencode, vibe, pi, Codex app-server, CommandCode), so a second adapter there proves nothing new;
the storage port (`@notrecode/storage`: `StorageDriver`, `openStorage`, `storage.driver`, the `sqlStorageCases` suite) had
only a test fixture behind it, SQLite `:memory:` through the same client. Postgres and PGlite were rejected for the
pilot: every plugin's migrations are SQLite dialect, so nothing past the suite would boot.

`PREFERRED` — `@notrecode/storage-libsql`, a `StorageDriver` over `@libsql/client` 0.18.0 through `@effect/sql-libsql`
4.1.7: a different engine build and client, the same dialect and file format. It touches no composition core file, and
`distribution.json` does not list it (not shipped; no bundle or `notre` change). Proof, `plugins/storage-libsql/test/libsql.test.ts`:

1. Substitution: the driver suite observes on libSQL what it observes on SQLite. It failed first: libSQL returns a BLOB
   as an `ArrayBuffer` and the port promises the `Uint8Array` it was written as, so the driver converts rows that carry one.
2. The runtime: `local({ storageDrivers: [libsqlDriver] })` with `storage.driver: libsql` boots every default built-in,
   opens `<home>/data/notrecode.sqlite` through libSQL (the test counts the opening), creates and lists a thread; the same
   home with the setting removed boots on SQLite and lists both threads.
3. Migration compatibility: a database migrated under one driver opens under the other with its `_migrations` ledger;
   the migration ran once across three sessions (sqlite → libsql → sqlite).
4. Unsupported capability: a read-only open fails with `LibsqlReadonlyUnsupported` naming `storage.driver sqlite`, and
   creates no file. It failed first with the guard removed (libSQL opened the file read-write).

Measured by `node plugins/storage-libsql/bench/drivers.ts` on this Mac (Apple M4, Node 24, load average 4–9), four runs,
two in each order, after the BLOB fix; boot is the `local` runtime with `pluginLoad: off` up to its first `threads.list`, median
of 5; statements are 2 000 each on one file:

| driver | cold boot | warm boot | autocommit insert | insert in one transaction | point select |
| --- | ---: | ---: | ---: | ---: | ---: |
| sqlite | 27–29 ms | 10–12 ms | 13–17 µs | 2–4 µs | 4–11 µs |
| libsql | 34–44 ms | 14–20 ms | 22–29 µs | 12–14 µs | 13–18 µs |

libSQL costs 7–15 ms more on a cold boot and 3–5× per statement inside a transaction (an async SDK call per statement against
`node:sqlite`'s synchronous one), and 7.5 MiB of native binary (`@libsql/darwin-arm64`) plus 1.5 MiB of JS. Nothing in
the release pays it. What the pilot leaves open:

1. `OPEN` a distribution names its storage drivers in code (`runtimeProfile({ storageDrivers })`), not in
   `distribution.json`, so `notre` cannot select libSQL; making that data is a composition-core change (chunk 3).
2. `OPEN` driver options: a remote libSQL database (`libsql://`, an auth token as `secret:ALIAS`) needs a
   `storage.libsql` section; `StorageOpenOptions` carries a file name, the read-only flag and `synchronous` only.
3. `OPEN` verification debt CF2 (another engine family running the plugins' SQL) stays open: libSQL speaks SQLite.

## Ordered implementation chunks
Each chunk owns distinct files; establish exact paths in the initial inventory and coordinate generated files before implementation.

1. **Inventory and guard**: add a standalone architecture test under `apps/cli/test/architecture/` and its fixture files only. Parse TypeScript imports, exports, `import()` and `require`; reject plugin runtime code in `apps/cli/src` except explicitly distribution-owned manifest/loader path, permit explicitly `import type` and approved contract subpaths. Resolve aliases and package exports; test negative static, dynamic and re-export cases, plus type-only positive. Initially report existing violations as migration inventory; make blocking when chunk 3 removes them. No broad allowlist of whole plugin packages.
2. **Manifest and resolver**: new distribution package files only. Define schema, lock, explicit resolver and closure validation; test duplicate IDs, incompatible versions, missing dependencies, custom distribution and malicious/untrusted entries. Manifest is not authorization to run untrusted code.
3. **Composition migration**: existing CLI/runtime source and their package manifests only; move built-in registry and runtime imports to distribution-owned loader, separate type/test dependencies, keep command behavior and supervisor/LKG paths. Flip guard to blocking in chunk 1's test configuration via a separately owned CI configuration file. Prove custom distribution substitutes one real adapter without core edits.
4. **Forge/F5**: forge/build files and benchmark files only. Embed distribution manifest and lazy graph, generate command closure and forge fingerprints, measure against baseline. Validate help, plugins, custom profile, dynamic discovery and failure fallback. Reject performance regression against a recorded agreed baseline, not invented thresholds.
5. **Pilot adapter**: storage or agent-runtime contract and adapter files only, selected after consumer inventory; add substitution/unsupported capability tests and migration compatibility. Avoid simultaneously changing composition core.

## Acceptance and open decisions
1. Release, checkout and third-party distributions boot with the same contract; missing and incompatible plugins fail clearly. CLI imports guard catches runtime imports and allows types.
2. Existing commands, version, supervisor, LKG, help, plugin lifecycle and profiles retain behavior; minimal adapter substitution is tested.
3. Emi artifacts demonstrate graph comparison and startup/RSS results; no performance claim until measurements exist.
4. Owner must choose first actual alternative provider and performance regression budget before approving implementation. No UI change or data migration is implied by the composition plan.

## Measured inventory

Chunk 1 of this plan: what `apps/cli/src` imports from each `@notrecode` package, and what the release bundle actually
builds. Measured by `node tooling/composition/inventory.ts --markdown` on this checkout (`main@origin` `1bb2820e`,
2026-11-28, Apple M4): 121 CLI sources parsed with oxc, then a rolldown build of `apps/cli/src/main.ts` with
`apps/cli/build.ts`'s externals and module split. Rerun it instead of quoting these numbers.

The five kinds are the ones chunk 1 asked for, and the rules live in `tooling/composition/imports.ts`:

1. `type-only`: the clause binds nothing at runtime (`import type`, or every named specifier written `type`).
2. `contract`: a published contract surface — a `packages/*` library's API, or a plugin subpath in `contractSubpaths`
   (`contracts`, `settings`, `schemas`, `options`, `exposure(s)`, `vocabulary`, `manifest`, `cli-settings`,
   `settings-contracts`, `config`).
3. `built-in registry`: a `/builtin` or `/builtins` subpath: registry entries, not an implementation.
4. `runtime`: a plugin's implementation — its root entry or any subpath outside that list.
5. `test-kit`: a package `apps/cli` declares in `devDependencies`.

### Headline

1. `apps/cli/src`: 299 `@notrecode` specifiers, 52 packages, 123 files — 32 type-only, 184 contract, 4 built-in registry,
   79 runtime code, 0 test kit. The type-only and contract imports are what a composition host is supposed to write; the
   79 runtime imports are the gap, and 60 of them are one generated table.
2. `packages/runtime/src`: 261 specifiers, 83 packages, 100 files — 13 type-only, 148 contract, 100 runtime code, 0 test
   kit. Of those 100, **90 are dynamic loads**: 70 rows of the generated loader table, 20 subpath loads. The 10 that stay
   static are the boot's own Layer composition, each reviewed.
3. The shipped bundle is not the import list: 437 chunks, 1 875 modules, 8.8 MiB after chunk 4's loader table (387 and
   1 873 before it: the table costs 50 chunk files and 0.5% of the bytes, and the entry chunk is byte-identical), of which
   873 modules come from 90 `plugins/*` packages and 213 from 14 `packages/*` libraries.
4. The entry chunk a bare `notre` evaluates is 3 modules, 1.1 KiB (`main.ts`, `version.ts`, `host/process-name`), and the
   boot after it is 125 ms for `notre --help` on the built Node bundle. The composition problem is therefore not the core's
   size: it is that `apps/cli` names 52 packages in `package.json` and `packages/runtime` 82, while the binary ships 90
   plugin ownership units — and that 29 imports still make a plugin's code a module edge rather than a loader row
   (19 in the CLI, 10 in the core).

### By package

The generated table below is `node tooling/composition/inventory.ts --markdown`, verbatim.

| package | imports | type-only | contract | built-in registry | runtime | test-kit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| @notrecode/acp | 2 | 1 | 0 | 0 | 1 | 0 |
| @notrecode/activity | 3 | 0 | 3 | 0 | 0 | 0 |
| @notrecode/agent-loop | 11 | 0 | 6 | 0 | 5 | 0 |
| @notrecode/artifacts | 1 | 0 | 1 | 0 | 0 | 0 |
| @notrecode/assist | 5 | 0 | 1 | 0 | 4 | 0 |
| @notrecode/budgets | 9 | 0 | 1 | 0 | 8 | 0 |
| @notrecode/capability-builtins | 2 | 0 | 1 | 1 | 0 | 0 |
| @notrecode/checkpoints | 4 | 1 | 3 | 0 | 0 | 0 |
| @notrecode/cli-plugin | 18 | 9 | 9 | 0 | 0 | 0 |
| @notrecode/code-intel | 1 | 0 | 1 | 0 | 0 | 0 |
| @notrecode/compute | 6 | 0 | 1 | 0 | 5 | 0 |
| @notrecode/compute-microvm | 1 | 0 | 1 | 0 | 0 | 0 |
| @notrecode/config | 13 | 0 | 3 | 1 | 9 | 0 |
| @notrecode/delegation | 1 | 0 | 1 | 0 | 0 | 0 |
| @notrecode/drafts | 2 | 0 | 2 | 0 | 0 | 0 |
| @notrecode/drop | 4 | 0 | 3 | 0 | 1 | 0 |
| @notrecode/federation | 4 | 0 | 3 | 0 | 1 | 0 |
| @notrecode/fleet | 5 | 0 | 1 | 0 | 4 | 0 |
| @notrecode/handoff | 2 | 0 | 2 | 0 | 0 | 0 |
| @notrecode/host | 21 | 0 | 21 | 0 | 0 | 0 |
| @notrecode/inbox | 6 | 0 | 3 | 0 | 3 | 0 |
| @notrecode/instructions | 1 | 0 | 1 | 0 | 0 | 0 |
| @notrecode/integration-queue | 1 | 0 | 1 | 0 | 0 | 0 |
| @notrecode/kernel | 24 | 10 | 14 | 0 | 0 | 0 |
| @notrecode/mcp | 18 | 3 | 5 | 0 | 10 | 0 |
| @notrecode/memory | 3 | 0 | 1 | 0 | 2 | 0 |
| @notrecode/models | 5 | 2 | 3 | 0 | 0 | 0 |
| @notrecode/observability | 7 | 1 | 3 | 0 | 3 | 0 |
| @notrecode/pairing | 2 | 0 | 1 | 0 | 1 | 0 |
| @notrecode/plugin-host | 1 | 0 | 1 | 0 | 0 | 0 |
| @notrecode/plugin-manager | 6 | 0 | 3 | 2 | 1 | 0 |
| @notrecode/portals | 2 | 0 | 2 | 0 | 0 | 0 |
| @notrecode/processes | 3 | 0 | 2 | 0 | 1 | 0 |
| @notrecode/prompt-stash | 1 | 0 | 1 | 0 | 0 | 0 |
| @notrecode/relay | 7 | 0 | 1 | 0 | 6 | 0 |
| @notrecode/reviews | 4 | 0 | 1 | 0 | 3 | 0 |
| @notrecode/runs | 8 | 0 | 6 | 0 | 2 | 0 |
| @notrecode/runtime | 26 | 1 | 25 | 0 | 0 | 0 |
| @notrecode/runtime-contracts | 8 | 0 | 8 | 0 | 0 | 0 |
| @notrecode/sdk | 5 | 1 | 4 | 0 | 0 | 0 |
| @notrecode/sessions | 3 | 0 | 2 | 0 | 1 | 0 |
| @notrecode/skills | 2 | 0 | 1 | 0 | 1 | 0 |
| @notrecode/storage-sqlite | 1 | 0 | 0 | 0 | 1 | 0 |
| @notrecode/threads | 14 | 2 | 6 | 0 | 6 | 0 |
| @notrecode/tools-core | 5 | 0 | 5 | 0 | 0 | 0 |
| @notrecode/transport | 5 | 0 | 5 | 0 | 0 | 0 |
| @notrecode/triggers | 2 | 0 | 2 | 0 | 0 | 0 |
| @notrecode/tui | 4 | 1 | 3 | 0 | 0 | 0 |
| @notrecode/watchtower | 1 | 0 | 1 | 0 | 0 | 0 |
| @notrecode/web-app | 4 | 0 | 4 | 0 | 0 | 0 |
| @notrecode/webmcp | 2 | 0 | 2 | 0 | 0 | 0 |
| @notrecode/workspace-jj | 3 | 0 | 3 | 0 | 0 | 0 |
| total | 299 | 32 | 184 | 4 | 79 | 0 |
### Plugin runtime code

`apps/cli/src`: 79 imports of a plugin's runtime code from 18 files, 79 reviewed in `tooling/composition/allow.json`.
19 of them are static module edges; the other 60 are rows of the generated per-command loader table.

`packages/runtime/src`: 100 imports of a plugin's runtime code, 10 static module edges and 90 dynamic loads. The 70
package roots are rows of the generated loader table (above); the 20 subpath loads (`/exposures`, `/notification`, …) are
written where they are used. The 10 static edges are the boot's own Layer composition plus three helpers, each reviewed
in `tooling/composition/allow.json` under `runtimeStatic`, with the reason it stays and what would remove it:

    packages/runtime/src/config-store-sqlite.ts @notrecode/storage-sqlite
    packages/runtime/src/config.ts @notrecode/federation/redaction
    packages/runtime/src/doctor-plugin.ts @notrecode/observability/health
    packages/runtime/src/profiles.ts @notrecode/events-bus
    packages/runtime/src/profiles.ts @notrecode/observability/decisions-sql
    packages/runtime/src/profiles.ts @notrecode/observability/health
    packages/runtime/src/profiles.ts @notrecode/observability/usage-store-sql
    packages/runtime/src/profiles.ts @notrecode/relay/carrier
    packages/runtime/src/profiles.ts @notrecode/storage-sqlite/platform
    packages/runtime/src/share-links-mount.ts @notrecode/share-links/page

The eight `*/config` edges between them are gone: a settings Schema is a contract surface, so `config` joins the
contract subpaths. `apps/cli/src` is unchanged at 79 reviewed imports (19 static, 60 generated rows); its remaining 19 are
pure formatters a plugin publishes (`mcp/render`, `/kebab`, `/schema-fields`, `/cli-naming`, `inbox/lines`,
`observability/usage-lines`, `memory/redaction`) plus `drop/seal`, `runs/scope`, `agent-loop/context|modes`,
`plugin-manager` and `storage-sqlite/platform`. Moving the formatters into a `packages/*` library is what would take the
CLI to zero; that move is a follow-up, not a one-line import change.

### Import graph (rolldown build of apps/cli/src/main.ts)

| scope | chunks | modules | bytes |
| --- | ---: | ---: | ---: |
| entry chunk | 1 | 3 | 1.1 KiB |
| entry + static imports | 1 | 3 | 1.1 KiB |
| release | 437 | 1875 | 8.8 MiB |
### Where the release graph comes from

| owner | packages | modules | rendered bytes |
| --- | ---: | ---: | ---: |
| plugins/* | 90 | 873 | 5.5 MiB |
| packages/* | 14 | 213 | 816.0 KiB |
| node_modules | 1 | 611 | 11.0 MiB |
| apps/cli | 1 | 119 | 1.3 MiB |
| apps/tui | 1 | 59 | 326.3 KiB |
### Distribution packages

packages/runtime/distribution.json lists 90 plugin packages; this bundle contains 90, the same set.

### The runtime imports `allow.json` reviews

Every pair below is a plugin's runtime code that `apps/cli/src` imports today. The reasons are in
`tooling/composition/allow.json`; the boundary test (`tooling/composition/test/boundary.test.ts`) fails on a new one, and
fails on an entry that no longer matches an import, so this list cannot rot silently.

| file | specifier |
| --- | --- |
| `apps/cli/src/commands/acp.ts` | `@notrecode/acp` |
| `apps/cli/src/commands/activity.ts` | `@notrecode/mcp/render` |
| `apps/cli/src/commands/drop.ts` | `@notrecode/drop/seal` |
| `apps/cli/src/commands/logs.ts` | `@notrecode/memory/redaction` |
| `apps/cli/src/commands/mcp.ts` | `@notrecode/mcp` |
| `apps/cli/src/commands/secrets.ts` | `@notrecode/mcp/render` |
| `apps/cli/src/commands/setup.ts` | `@notrecode/plugin-manager` |
| `apps/cli/src/context-env.ts` | `@notrecode/runs/scope` |
| `apps/cli/src/contributed-loaders.gen.ts` | every specifier: the generated loader table |
| `apps/cli/src/contributed-parser.ts` | `@notrecode/mcp/schema-fields` |
| `apps/cli/src/errors.ts` | `@notrecode/mcp/kebab` |
| `apps/cli/src/exposed/call.ts` | `@notrecode/mcp/render` |
| `apps/cli/src/exposed/manifest.ts` | `@notrecode/mcp/cli-naming`, `@notrecode/mcp/render` |
| `apps/cli/src/exposed/plan.ts` | `@notrecode/mcp/kebab`, `@notrecode/mcp/schema-fields` |
| `apps/cli/src/lkg/data.ts` | `@notrecode/storage-sqlite/platform` |
| `apps/cli/src/main.ts` | `@notrecode/processes/supervisor/daemon` |
| `apps/cli/src/registry.ts` | `@notrecode/agent-loop/context`, `@notrecode/agent-loop/modes` |
| `apps/cli/src/repl-loop.ts` | `@notrecode/agent-loop/modes`, `@notrecode/inbox/lines`, `@notrecode/observability/usage-lines` |

Two patterns in that list are worth naming for chunk 3, because they are helpers, not plugins: `@notrecode/mcp/render`,
`/kebab`, `/schema-fields`, `/cli-naming` (9 imports, four files) are pure functions over a Schema or a string that the
CLI's own output path needs, and `@notrecode/drop/seal` seals a drop with no server. Each could move into a `packages/*`
library, which removes a plugin's code from the CLI's static graph without a manifest.

### The distribution

`packages/runtime/distribution.json` is the data chunk 3 asked for, and it invents no format: a distribution is the set of
plugin packages a build ships, plus a default profile — which is what the profile feature already is. The two are kept
apart in the file:

1. `packages`: 90 `@notrecode/*` plugin package names, the minimal list of what this build ships or makes installable. The
   inventory compares it with the bundle's own plugin packages on every run (the measured bundle had 89 listed, 89
   contained, the same set; `starters` joined both after that measurement), so the list cannot claim a set the binary does
   not contain nor leave one out.
2. `profile`: a `notrecode.profile` document, decoded with `UserProfileFile` from `packages/runtime/src/config.ts` — the
   format `notre --profile` reads. Its `plugins.builtin` record names the 68 built-in ids in boot order, each with no
   setting, so a built-in keeps its own default and nothing is duplicated. (The profile code already reads that record's
   keys as the built-in ids a profile switches: `ActiveProfile.builtinIds`.)

`packages/runtime/src/builtins.ts` still declares each entry (id, config Schema, lazy loader) and reads the set and
their order from that profile: `fromDistribution` maps the declared entries onto it and throws when the two disagree, so
an edited profile cannot quietly drop a built-in or name one that has no entry — which is exactly what main's `starters`
built-in did before `distribution.json` listed it, at import time, in every entry point.

Chunk 3 lands the layering itself: `UserProfiles.overlay` applies the distribution's settings first, the installation
over them, the selected profile over both, and `mergeConfig` then the project — so a profile overrides the base and a
project overrides the profile, as before, one level lower. An entry with no field states "shipped, default unchanged",
so naming the built-in set in `plugins.builtin` adds no installation setting (and hands no boot 68 ids to validate).
`profiles.list` returns it as `base`, beside the profiles: it is a layer, not a choice, so it is not one of the names a
person switches to. Tests: `plugins/config/test/profiles.test.ts` (the overlay order, a boot's `layers`, the listed
base) — a `profiles.get` detail now starts at `distribution` then `project` then `home`.

The distribution also models what the runtime registry deliberately is not: the CLI profile appends three more entries
(`plugin-manager`, the capability built-ins, and `config` last), which belong to their own packages. Those are still
static imports: making them distribution entries is the migration chunk (chunk 3 of the plan), not this one.

### The loader table

`packages/runtime/src/plugin-loaders.gen.ts` is generated by `node tooling/composition/loaders.ts`, registered in
`tooling/regen` as `distribution-loaders`: one row per plugin package the core loads,
`'@notrecode/threads': () => import('@notrecode/threads')`, and `loadPlugin('<package>')` hands back the module typed by its
specifier, so a caller still destructures the plugin factory it expects. The 70 package roots that used to be written out
in 50 built-in entry files now live in that one file. `packages/runtime/distribution.json` decides what may appear: a
source naming a package the manifest does not ship fails generation with the package and the fix, not boot.

The boundary test holds both halves: no source under `packages/runtime/src` writes a plugin's package root itself, and
every row of the table is a package the manifest ships.

Cost, measured on this checkout (medians of 5 runs of the built Node bundle; entry chunk from `apps/cli/build.ts
--no-binaries`): the entry chunk is unchanged at 1 085 bytes / 3 modules and the boots are unchanged (`--help` 122 ms,
`status` 283 → 298 ms, `config get` 232 → 211 ms, `threads list` 237 → 205 ms). The release grew from 386 to 436 chunk
files and 10 918 571 to 10 971 606 bytes (+0.5%): consolidating the loads into one shared module loses the bundler's
inline-into-the-importer saving for about fifty small dynamic targets. The same packages load at the same moment, so
behaviour is identical.

### What a boot reads of a plugin, and where it lives

`DECIDED` — a boot reads a plugin's settings Schema and the formats it decodes before any plugin loads from the plugin's
`contracts` subpath, never from its root entry. A module that a static chunk and the loader's `import('@notrecode/models')`
both reach is assigned to one chunk, and the static edge names it: two boot sources did that for `@notrecode/models`, so
`apps/cli/test/cli.system.test.ts`'s budget ("the chunk holding `Check the account plugin, or configure
models.accounts.` stays out of the profile's static closure", `plans/03-harness.md`) failed.
`packages/capability-builtins/src/builtins.ts` read `ModelsSettings` from `@notrecode/models/settings`, and
`apps/cli/src/scripted.ts` read `ScriptFile`/`toTurn` from the package root — the crossing `allow.json` reviewed with
"moving that Schema and `toTurn` into the plugin's `contracts` subpath is what removes this review".

Both now live in `@notrecode/models/contracts`, the module the boot already imports for the operation contracts and
`ModelId`; `plugins/models/src/config.ts` keeps the service and the layer, `scripted.ts` keeps the provider, and the
`./settings` subpath is gone with the Schema nothing imports any more. Measured on this checkout (a rolldown build of
`apps/cli/src/main.ts`, walking the static imports the test's `eagerChunks` walks): before,
`profile-*.mjs` imported `{m as ye}` from the models chunk (the entry's `config`) and `scripted-*.mjs` imported it too;
after, no static path from the profile chunk reaches it (`src-9Qt3B82o.mjs: not in the boot's closure`).

### Gate

`tooling/composition/test/boundary.test.ts` (8 tests) is the guard: the classification fixtures; the real tree (no CLI import
of a plugin's runtime code without a review, no stale review); the distribution the allowlist names (its default profile
against the registry, its package list against the workspace); the generated loader table (no source writes a plugin's
package root, every row is a shipped package); and the core's static edges (exactly the reviewed `runtimeStatic` list).
`packages/runtime/test/builtins.test.ts` (10 tests) pins the enabled-by-default id list the registry resolves; main already
carries `tui` (`582fc4b0`) and `starters`, so the list needed no change once the distribution listed both. The drift check
makes the pair self-enforcing: a built-in declared without its distribution entry throws at import.

## Dependency classification

Chunks 1–3 put the plugin set behind a distribution manifest and a generated loader table; the manifests were not part
of that. `apps/cli/package.json` declared 60 direct packages and `packages/runtime/package.json` 88, and nothing said
which of them a line of the package names. This section is the answer, regenerated by

    node tooling/composition/inventory.ts --markdown --no-graph

which prints the two tables below from the sources: `tooling/composition/dependencies.ts` classifies every direct
dependency from the imports the package writes, reusing the parser and the kind rules in `imports.ts` (`import type` and
an all-`type` named clause bind nothing, a `/builtin` subpath is a registry entry, a dynamic `import()` is a loader row,
everything else is a value import). `src/` is read apart from the tests and build scripts, because that split is what
tells a runtime dependency from a test kit. No row was decided by hand.

Five verdicts:

1. `runtime` — a value import under `src/`: the package's own code loads it, so it is a `dependency`.
2. `built-in registry` — only a `/builtin` or `/builtins` subpath: a registry entry rather than an implementation, and
   still a module the code evaluates.
3. `type-only` — `src/` names it in an erased clause only: a `devDependency`.
4. `test kit` — nothing under `src/` names it; the tests and the build scripts do: a `devDependency`.
5. `unused` — nothing names it. Nothing keeps it.

### Direct dependencies (apps/cli)

58 direct dependencies, from 124 src files and 197 tests and build scripts: 54 runtime, 0 built-in registry, 0 type-only, 4 test kit, 0 unused.

| package | section | verdict | src value | src type-only | tests/scripts |
| --- | ---: | ---: | ---: | ---: | ---: |
| @agentclientprotocol/sdk | devDependencies | test kit | 0 | 0 | 1 |
| @effect/platform-node | dependencies | runtime | 11 (2 dynamic) | 0 | 183 |
| @notrecode/acp | dependencies | runtime | 1 (1 dynamic) | 1 | 0 |
| @notrecode/activity | dependencies | runtime | 3 | 0 | 2 |
| @notrecode/agent-loop | dependencies | runtime | 11 (2 dynamic) | 0 | 5 |
| @notrecode/artifacts | dependencies | runtime | 1 | 0 | 0 |
| @notrecode/assist | dependencies | runtime | 5 (4 dynamic) | 0 | 2 |
| @notrecode/budgets | dependencies | runtime | 9 (8 dynamic) | 0 | 0 |
| @notrecode/capability-builtins | dependencies | runtime | 2 | 0 | 0 |
| @notrecode/checkpoints | dependencies | runtime | 3 | 1 | 0 |
| @notrecode/cli-plugin | dependencies | runtime | 9 | 9 | 0 |
| @notrecode/code-intel | dependencies | runtime | 1 | 0 | 0 |
| @notrecode/compute | dependencies | runtime | 6 (5 dynamic) | 0 | 0 |
| @notrecode/compute-microvm | dependencies | runtime | 1 | 0 | 0 |
| @notrecode/config | dependencies | runtime | 13 (9 dynamic) | 0 | 5 |
| @notrecode/delegation | dependencies | runtime | 1 | 0 | 0 |
| @notrecode/drafts | dependencies | runtime | 2 | 0 | 0 |
| @notrecode/drop | dependencies | runtime | 4 | 0 | 0 |
| @notrecode/federation | dependencies | runtime | 4 (1 dynamic) | 0 | 0 |
| @notrecode/fleet | dependencies | runtime | 5 (4 dynamic) | 0 | 0 |
| @notrecode/handoff | dependencies | runtime | 2 | 0 | 0 |
| @notrecode/host | dependencies | runtime | 21 | 0 | 6 |
| @notrecode/inbox | dependencies | runtime | 6 (2 dynamic) | 0 | 2 |
| @notrecode/instructions | dependencies | runtime | 1 | 0 | 0 |
| @notrecode/integration-queue | dependencies | runtime | 1 | 0 | 0 |
| @notrecode/kernel | dependencies | runtime | 14 | 10 | 21 |
| @notrecode/kernel-test | devDependencies | test kit | 0 | 0 | 10 |
| @notrecode/mcp | dependencies | runtime | 15 (2 dynamic) | 3 | 6 |
| @notrecode/memory | dependencies | runtime | 3 (1 dynamic) | 0 | 0 |
| @notrecode/models | dependencies | runtime | 4 | 1 | 4 |
| @notrecode/observability | dependencies | runtime | 6 (2 dynamic) | 1 | 1 |
| @notrecode/pairing | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/plugin-host | dependencies | runtime | 1 | 0 | 1 |
| @notrecode/plugin-manager | dependencies | runtime | 6 | 0 | 0 |
| @notrecode/portals | dependencies | runtime | 2 | 0 | 0 |
| @notrecode/processes | dependencies | runtime | 3 (1 dynamic) | 0 | 0 |
| @notrecode/prompt-stash | dependencies | runtime | 1 | 0 | 0 |
| @notrecode/relay | dependencies | runtime | 7 (6 dynamic) | 0 | 13 |
| @notrecode/reviews | dependencies | runtime | 4 (3 dynamic) | 0 | 0 |
| @notrecode/runs | dependencies | runtime | 8 (1 dynamic) | 0 | 9 |
| @notrecode/runtime | dependencies | runtime | 25 (5 dynamic) | 1 | 15 |
| @notrecode/runtime-contracts | dependencies | runtime | 8 | 0 | 0 |
| @notrecode/sdk | dependencies | runtime | 4 (3 dynamic) | 1 | 0 |
| @notrecode/sessions | dependencies | runtime | 3 (1 dynamic) | 0 | 0 |
| @notrecode/skills | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/storage-sqlite | dependencies | runtime | 1 | 0 | 10 |
| @notrecode/threads | dependencies | runtime | 12 (6 dynamic) | 2 | 17 |
| @notrecode/tools-core | dependencies | runtime | 5 | 0 | 5 |
| @notrecode/transport | dependencies | runtime | 5 | 0 | 14 |
| @notrecode/triggers | dependencies | runtime | 2 | 0 | 0 |
| @notrecode/tui | dependencies | runtime | 3 | 1 | 0 |
| @notrecode/watchtower | dependencies | runtime | 1 | 0 | 0 |
| @notrecode/web-app | dependencies | runtime | 4 | 0 | 1 |
| @notrecode/webmcp | dependencies | runtime | 2 | 0 | 0 |
| @notrecode/workspace-jj | dependencies | runtime | 3 | 0 | 2 |
| @playwright/test | devDependencies | test kit | 0 | 0 | 2 |
| effect | dependencies | runtime | 149 | 1 | 269 |
| rolldown | devDependencies | test kit | 0 | 0 | 5 |
### Direct dependencies (packages/runtime)

88 direct dependencies, from 104 src files and 55 tests and build scripts: 87 runtime, 0 built-in registry, 0 type-only, 1 test kit, 0 unused.

| package | section | verdict | src value | src type-only | tests/scripts |
| --- | ---: | ---: | ---: | ---: | ---: |
| @effect/platform-node | dependencies | runtime | 1 (1 dynamic) | 0 | 13 |
| @notrecode/activity | dependencies | runtime | 2 (2 dynamic) | 0 | 2 |
| @notrecode/advisor | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/agent-loop | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/agent-mail | dependencies | runtime | 2 (2 dynamic) | 0 | 0 |
| @notrecode/agent-plan | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/agent-presets | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/agent-runtimes | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/ai-accounts | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/artifacts | dependencies | runtime | 4 (2 dynamic) | 0 | 1 |
| @notrecode/backlog | dependencies | runtime | 3 (2 dynamic) | 0 | 0 |
| @notrecode/budgets | dependencies | runtime | 3 (2 dynamic) | 0 | 0 |
| @notrecode/cache | dependencies | runtime | 3 (1 dynamic) | 0 | 0 |
| @notrecode/carrier-iroh | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/carrier-lan | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/compositions | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/compute | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/compute-boatdev | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/compute-docker | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/compute-hetzner | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/compute-local | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/compute-microvm | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/compute-ssh | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/decide | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/delegation | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/discovery | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/docklayout | dependencies | runtime | 12 (10 dynamic) | 0 | 8 |
| @notrecode/drafts | dependencies | runtime | 2 (1 dynamic) | 0 | 1 |
| @notrecode/drop | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/dsh-compat | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/events-bus | dependencies | runtime | 2 | 0 | 0 |
| @notrecode/external-hooks | dependencies | runtime | 3 (2 dynamic) | 0 | 0 |
| @notrecode/federation | dependencies | runtime | 4 (3 dynamic) | 0 | 1 |
| @notrecode/fleet | dependencies | runtime | 1 (1 dynamic) | 0 | 1 |
| @notrecode/goals | dependencies | runtime | 2 (2 dynamic) | 0 | 0 |
| @notrecode/handoff | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/inbox | dependencies | runtime | 3 (2 dynamic) | 1 | 3 |
| @notrecode/integration-queue | dependencies | runtime | 3 (2 dynamic) | 0 | 0 |
| @notrecode/invites | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/keep-awake | dependencies | runtime | 2 (2 dynamic) | 0 | 1 |
| @notrecode/kernel | dependencies | runtime | 45 (2 dynamic) | 7 | 31 |
| @notrecode/kernel-test | devDependencies | test kit | 0 | 0 | 7 |
| @notrecode/language-host | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/leftovers | dependencies | runtime | 2 (2 dynamic) | 0 | 0 |
| @notrecode/mcp | dependencies | runtime | 13 (4 dynamic) | 0 | 8 |
| @notrecode/members | dependencies | runtime | 3 (2 dynamic) | 0 | 2 |
| @notrecode/notification-os | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/notification-routing | dependencies | runtime | 1 (1 dynamic) | 0 | 1 |
| @notrecode/observability | dependencies | runtime | 7 (3 dynamic) | 1 | 3 |
| @notrecode/pairing | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/participants | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/plans | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/plugin-host | dependencies | runtime | 4 (2 dynamic) | 3 | 1 |
| @notrecode/policies | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/pools | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/portals | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/pr-steward | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/presence | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/project-checks | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/prompt-stash | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/references | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/relay | dependencies | runtime | 7 (2 dynamic) | 0 | 0 |
| @notrecode/reviews | dependencies | runtime | 4 (2 dynamic) | 0 | 0 |
| @notrecode/runs | dependencies | runtime | 2 (1 dynamic) | 0 | 4 |
| @notrecode/runtime-contracts | dependencies | runtime | 12 | 0 | 2 |
| @notrecode/secret-stores | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/secret-vaults | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/self-improve | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/server-clients | dependencies | runtime | 5 (2 dynamic) | 1 | 0 |
| @notrecode/share-links | dependencies | runtime | 4 (1 dynamic) | 0 | 1 |
| @notrecode/side-chat | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/skills | dependencies | runtime | 2 (2 dynamic) | 0 | 0 |
| @notrecode/spaces | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/starters | dependencies | runtime | 2 (2 dynamic) | 0 | 1 |
| @notrecode/storage | dependencies | runtime | 3 | 0 | 0 |
| @notrecode/storage-sqlite | dependencies | runtime | 1 | 0 | 1 |
| @notrecode/task-collab | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/team | dependencies | runtime | 2 (1 dynamic) | 0 | 1 |
| @notrecode/thread-notify | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/threads | dependencies | runtime | 1 (1 dynamic) | 0 | 9 |
| @notrecode/tools-core | dependencies | runtime | 1 (1 dynamic) | 0 | 0 |
| @notrecode/transport | dependencies | runtime | 2 | 1 | 4 |
| @notrecode/triggers | dependencies | runtime | 1 (1 dynamic) | 0 | 1 |
| @notrecode/tui-mcp | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/web-app | dependencies | runtime | 4 (3 dynamic) | 0 | 2 |
| @notrecode/web-tools | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| @notrecode/webmcp | dependencies | runtime | 2 (1 dynamic) | 0 | 0 |
| effect | dependencies | runtime | 240 | 8 | 61 |

What the first run proved unnecessary, and what each survivor is:

| manifest | package | was | now | evidence |
| --- | --- | --- | --- | --- |
| `apps/cli` | `@effect/sql-sqlite-bun` | `dependencies` | dropped | no import in the package: the Bun driver is `plugins/storage-sqlite/src/bun.ts`, which declares it |
| `apps/cli` | `zod` | `devDependencies` | dropped | no import in the package |
| `apps/cli` | `rolldown` | `dependencies` | `devDependencies` | `apps/cli/build.ts` and the bundle tests only, never `src/` |

The other 57 declarations stay, each with a line the package writes behind it: `effect` (149 value imports),
`@effect/platform-node` (11), and 52 `@notrecode` packages — the libraries the CLI composes (`@notrecode/kernel` 14,
`@notrecode/runtime` 25, `@notrecode/transport` 5, …) and the plugin packages whose command modules
`apps/cli/src/contributed-loaders.gen.ts` loads with a dynamic import. A dynamic import is a row of that generated table,
so the package must resolve at build time, but nothing is evaluated until its command runs. `@notrecode/kernel-test`,
`@playwright/test`, `@agentclientprotocol/sdk` and `rolldown` are the test kits, and they sit in `devDependencies`.

`packages/runtime` lost nothing: 87 of its 88 direct packages are named by its own `src/`, 32 of them only through
`plugin-loaders.gen.ts` (the table's 70 rows, one per shipped plugin), 9 as the boot's reviewed static edges, and the rest
as the contract modules a built-in factory reads; `@notrecode/kernel-test` is already a `devDependency`. A package the
table would have called `unused` there is one the loader table would have failed to resolve at build time.

The gate is a test, not this table: `tooling/composition/test/boundary.test.ts` now fails when a direct dependency of
either manifest is one the package's own imports do not name, and when a package `src/` loads sits in
`devDependencies` (or one `src/` only erases, or only the tests name, sits in `dependencies`).
