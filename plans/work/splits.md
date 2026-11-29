# Splitting contract from implementation: storage and agent runtimes

Snapshot `v2026-11-29`. Answers the owner's question — "are some things all stuffed in some plugins and should be split
apart, so one could provide a different implementation for a specific part?" — for the two boundaries
[composition.md](composition.md) ranked first: storage and agent runtimes. Tracker A2. Chunk evidence comes from reading
the sources named below; nothing here is a runtime measurement.

## Method

A surface is **contract** when a second implementation must reproduce it for callers to keep working: operation ids and
their input/output/error codecs, service tags, option Schemas (the config keys people write), exported types and errors,
and the documented behaviour of the helpers callers import. It is **implementation** when only the current provider
needs it: which engine is opened, which flags or pragmas are set, how a stream is parsed, how a process is spawned.

A split is worth doing only when a plausible second provider exists and the seam already exists in the kernel: operations
are Effect Schema contracts a plugin contributes, and services are Effect tags. Neither plugin needs a new kernel concept.

## Inventory: `plugins/storage-sqlite`

Small: 116 lines of source across 7 files, 5 entry points, no operations.

| Surface                                                                                            | Where                                             | Kind           | Note                                                                                    |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------- |
| `migrate({ plugin, migrations })`: per-plugin bookkeeping, ordered, one transaction, returns applied | `src/index.ts:19-36`                              | contract       | Called by 105 files. Dialect-neutral SQL; no SQLite API in it.                           |
| `transaction(effect)`                                                                              | `src/index.ts:12-13`                              | contract       | Runs against `SqlClient.SqlClient` only.                                                |
| `Migration` (`id`, `run`)                                                                          | `src/index.ts:5-9`                                | contract       | The type 33 files import type-only.                                                     |
| `StorageSettings`, `SqliteSynchronous` (config key `storage.sqlite.synchronous`)                    | `src/settings.ts:7-17`                            | contract       | The config document schema (`packages/runtime/src/config.ts:267,328`).                    |
| `SqlClient.SqlClient`                                                                              | `effect/sql`                                      | contract       | The port plugins actually program against; already a service tag in the kernel's sense.  |
| Driver port shape `(filename) => Layer<SqlClient.SqlClient>`                                       | `packages/runtime/src/profiles.ts:203,455`        | contract, implicit | Only a code hook (`ProfileOptions.sqlite`), unused outside `profiles.ts`; no config key. |
| Opening `node:sqlite` / `bun:sqlite` / Durable Object storage                                       | `src/node.ts`, `src/bun.ts`, `src/durable-object.ts` | implementation | Separate entries so no bundle imports the other platform's driver.                      |
| Pragmas: WAL, `foreign_keys = ON`, `synchronous` NORMAL/FULL, 5 s busy timeout                      | `src/pragmas.ts:13-21`, `src/node.ts:6`           | implementation | The harness's durability policy behind `synchronous`.                                   |
| Platform pick by `'Bun' in globalThis`                                                             | `src/platform.ts:17-20`                           | implementation | Lazy import per platform.                                                               |

### What a second implementation must re-do today

1. **Import the adapter for dialect-neutral code.** 105 files write `from '@maocode/storage-sqlite'` (112 import lines,
   and 215 files import the package overall) to get `migrate`/`transaction`/`Migration`, which contain no SQLite API.
   A Postgres or in-memory provider cannot be installed without the SQLite adapter installed next to it.
2. **Fork the config schema.** `StorageSettings` lives in the adapter, so `storage.sqlite.synchronous` is the only
   storage option the config document can express. There is no key naming a driver.
3. **Patch the runtime.** Selecting another engine means editing `packages/runtime/src/profiles.ts:455`; the only seam is
   a profile option no caller uses.
4. **No in-package kit.** The driver behaviour suite is `packages/conformance/src/adapters/sql-storage.ts:1-82`, which
   imports the adapter itself. A third-party driver can be tested only by editing `@maocode/conformance`.

## Inventory: `plugins/agent-runtimes`

Large: 2,005 lines of source across 13 files, 5 built-in runtimes, 4 operations.

| Surface                                                                                                       | Where                                            | Kind           | Note                                                                                           |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------- | ---------------------------------------------------------------------------------------------- |
| `agent.external.account`, `agent.external.rateLimits`, `agent.external.accountFailed`                          | `src/contracts.ts:227-272`                       | contract       | Filled by `@maocode/ai-accounts`; the file already says "this package only defines the contract". |
| `harness.versionTargets`                                                                                       | `src/version-targets.ts:5-10`                    | contract       | An operation defined in an implementation file; `@maocode/ai-accounts` consumes it.             |
| `ExternalRuntimeOptions`, `ExternalAgentDefinition`                                                            | `src/contracts.ts:34-64`                         | contract       | Plugin options (the `binary`, `args`, `model`, `resume`, `accountAttempts`, `auth` keys).        |
| `ExternalEvent`, `ExternalProcessResult`, `ExternalTurnInput`, `ExternalTurnOutput`, `ExternalRateLimitWindow`, `ExternalAccountLease` | `src/contracts.ts:67-220`                        | contract       | Wire and journal shapes.                                                                        |
| `ExternalAgentFailure`, `ExternalAccountUnavailable`                                                           | `src/contracts.ts:148-208`                       | contract       | Errors a caller matches on.                                                                     |
| Agent/protocol id vocabulary, `externalTurnKind(Of)`, `sessionMarkerKind`                                       | `src/contracts.ts:7-31`                          | contract       | The `agent.external.<id>` run kind is the durable run identity.                                 |
| `agent.osc` notification kind, dedupe key, subject                                                             | `src/notification.ts:14-33`                      | contract       | Kind declaration; only `publishAgentOsc` below it is implementation.                            |
| `ExternalProtocol` port (`binary`, `args`, `stdin`, `defaultModel`, `parseLine`, `report`, `hint`)               | `src/contracts.ts:154-201`                       | contract       | The seam a new CLI provider fills. Already documented as `@internal`.                            |
| Five protocol adapters (Claude Code, Codex, OpenCode, Copilot, Vibe)                                            | `src/protocols.ts`, `protocol-copilot.ts`, `protocol-opencode.ts`, `protocol-vibe.ts`, `protocol-lines.ts` | implementation | 766 lines: flags, JSON line shapes, report files, model aliases.                                |
| Process runner, remote (fleet) runner, turn body, thread history/session marker, OSC publish                    | `src/process.ts`, `src/remote-process.ts`, `src/turn.ts`, `src/history.ts`, `src/notification.ts:52-78` | implementation | Spawning, streaming, approval mode, accounts, resume, usage.                                    |
| Kernel plugin wiring (`agent.run`, `agents.list`, `agents.get`, `agent.interrupt`, default agent)                | `src/plugin.ts`, `src/index.ts`                   | implementation | The generic runtime; the five constructors only pick a protocol, id and defaults.                |

### What a second implementation must re-do today

1. **The protocol id is a closed enum.** `ExternalProtocolId` is `Schema.Literals([...five built-ins])`
   (`src/contracts.ts:30`) and `protocolOf` reads a private record (`src/protocols.ts:295-332`). A team adding its own
   CLI must edit the contracts file and the registry — a fork of the package, not a registration.
2. **Contracts live in the adapter package.** `@maocode/ai-accounts` (`src/plugin.ts`, `src/version-inventory.ts`),
   `packages/runtime/src/builtins.ts`, `packages/capability-builtins/src/builtins.ts`, `verification/src/checks/clis.ts`
   and acceptance import contracts from `@maocode/agent-runtimes`, so the contract cannot ship without the five CLIs.
3. **No protocol-level substitution kit.** Tests drive a real fake CLI (`test/fixtures/fake-cli.mjs`,
   `test/protocols-*.test.ts`), which proves the process layer but not that a third-party protocol can be registered and
   run without touching the five built-ins.

## Order and seams

Storage first: smaller, no operations, one port already exists (Effect's `SqlClient`).

1. **Interface package** `@maocode/storage` (`packages/storage`): `Migration`, `migrate`, `transaction`, the option
   Schemas (`SqliteSynchronous`, `StorageSettings` plus a `storage.driver` key defaulting to `sqlite`), the
   `StorageDriver` port and its registry (`openStorage`), and the substitution kit (the driver cases now in
   `@maocode/conformance`).
2. **Adapter package** `@maocode/storage-sqlite` (`plugins/storage-sqlite`): the three drivers, the pragmas, the platform
   pick, registering itself as the `sqlite` driver. Same config keys, same errors, same operations (none).
3. **Consumers** move to `@maocode/storage` for what is dialect-neutral; driver entries (`/node`, `/bun`,
   `/platform`, `/durable-object`) stay on the adapter.
4. **Substitution proof**: a test boots the kernel on the fake in-memory driver selected by config and runs the
   migration and transaction read/write paths; the same cases run against the real driver, and the fake is a fixture in
   the interface package.

Agent runtimes next, same recipe: interface package `@maocode/agent-runtime-contracts` (operations, option Schemas,
types, errors, the `ExternalProtocol` port opened to an injectable registry, `agent.osc` kind, a fake protocol fixture
and the port's substitution cases), adapter `@maocode/agent-runtimes` (the five protocols, process/remote/turn/history/
notification/plugin, the five constructors). Consumers of contracts move to the contracts package. Behaviour, ids, config
keys and errors stay identical.

Not split: the `SqlClient` engine itself (Effect owns it), `migrate`'s SQL dialect (one dialect, deliberately), and any
notification or secret boundary already split in the earlier waves.

## Landed

Snapshot `v2026-11-29`; both splits are in.

The series is named by subject rather than by id: refining or landing it rewrites commit ids, and a plan that quotes one
goes stale the next time the line moves.

1. `docs(plans): audit what storage and agent runtimes own`. This document's surface tables and the "what a second
   provider must re-do" lists.
2. `refactor(storage): split the SQL contract from the SQLite adapter`. `packages/storage` holds `Migration`,
   `migrate`, `transaction`, the option Schemas, the `StorageDriver` port and `openStorage`; `plugins/storage-sqlite`
   keeps the three drivers and registers `sqliteDriver`. 105 callers moved to the contract, `storage.driver` (default
   `sqlite`) selects, and `storageDrivers` lets a profile load another.
3. `test(storage): prove a second driver through the contract`. The driver cases moved to `@maocode/storage/testing`;
   `packages/storage/test` adds an in-memory driver fixture and a test that boots the kernel on both drivers by config,
   plus the unknown-driver failure.
4. `refactor(agent-runtimes): split the runtime contract from its five CLIs`.
   `packages/agent-runtime-contracts` holds the four operations, the option Schemas, the types, the errors, the
   `ExternalProtocol` port with `protocolRegistry` and `UnknownProtocol`, the `agent.osc` kind and `./testing`;
   `plugins/agent-runtimes` keeps the five protocols and the runtime, and `externalAgentPlugin(definition, { protocols })`
   runs a provider's own protocol. `@maocode/ai-accounts` imports the contract package.

A fifth commit, `chore(lint): lower the knip caps the two splits made loose`, brings `tooling/knip/caps.json` down to what
the tree now has; nothing else moves with it.

Deliberately open: the SQL dialect itself (one dialect, by design); down migrations; and a second *engine* behind the
storage contract (the in-memory driver proves the port, not another engine).

Closed since: an end-to-end turn on a third-party protocol that spawns its CLI. `test/third-party.protocol.test.ts` ran
the runtime and reported it through `harness.versionTargets` with no process; it now boots the boot's `Protocols` layer,
runs one thread's turn through the fixture CLI and lands the reply in the thread, and refuses an id nothing registered with
`UnknownProtocol` naming the ids that boot loaded. A provider is a definition plus a protocol, the same shape the five
built-ins take.
