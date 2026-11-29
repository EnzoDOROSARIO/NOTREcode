# Agent runtimes A2 — what remains after the split

> Versioned 2026-11-29 from the lead thread's working copy (`plans/a2-agent-runtimes.md`), read against
> `main@origin` `2ca498791a51`. The file keeps the finding, the seam and the proof; the per-chunk executor prose is
> dropped because the chunk map below already fixes ownership.

Status: `DECIDED` direction (one interface package, an injectable protocol registry, one substitution test). The split
**landed**: `packages/agent-runtime-contracts` exists on `main@origin` (`@maocode/agent-runtime-contracts`) and
`plans/work/splits.md` records it. Do not create it again.

## Finding: the split landed half the seam

1. Landed: protocol id is a `Schema.String` pattern (`contracts.ts:35-36`), `UnknownProtocol` exists
   (`:283-287`), and `protocolRegistry(...)` resolves ids.
2. Missing: the registry is a factory called inside one plugin's `setup` (`plugins/agent-runtimes/src/plugin.ts:106`),
   not a service a boot provides. So a provider cannot register a sixth protocol beside the five; it replaces the list.
3. Missing: nothing proves substitution. `plugins/agent-runtimes/test/third-party.protocol.test.ts:48-82` has three
   cases and spawns no process.

## Seam: factory → service tag

1. Add `ProtocolRegistrations` as a `Context.Service` in `packages/agent-runtime-contracts/src/protocols.ts`;
   `ProtocolRegistry` keeps `of(id): Option<ExternalProtocol>` and `known(): ReadonlyArray<string>` (`:8-13`), so
   callers and tests keep working.
2. Add `withProtocols(base, extra): ProtocolRegistry` — later ids win, `known()` is registration order, built-ins
   first.
3. The contract cannot name the five built-ins (they live in the adapter, `plugins/agent-runtimes/src/protocols.ts:321`).
   The contract exports `protocolsLayer(protocols)`; the adapter exports
   `defaultProtocolsLayer = protocolsLayer(builtinProtocols)`.
4. `plugin.ts:106` reads the tag instead of the factory; `extra.protocols` becomes `Effect.provideService` of
   `protocolsLayer([...builtinProtocols, ...extra.protocols])`. `UnknownProtocol` at `:108-114` stays byte-identical
   (same fields, same hint wording).
5. Defaults unchanged: config key `protocol`, the five ids, run kinds `agent.external.<agent id>`, error tags. A boot
   that registers nothing resolves exactly the five.

## Substitution proof

1. Fixture `packages/agent-runtime-contracts/test/fixtures/fake-protocol-cli.mjs`: reads `--prompt <text>` and
   optional `--resume <id>`, writes one JSON line per event (`{"session":"s1"}`, `{"text":"echo: <prompt>"}`, then a
   usage line), exits 0; `--hang` never exits. A plain `node` script needs no `node:*` import, and
   `packages/transport/test/no-node-imports.test.ts` skips `test/` and `fixtures/` paths.
2. `testing.ts` gains `fakeProtocolCli` (resolved via `import.meta.resolve`) and a fourth `protocolCases` entry: *one
   parseLine line yields a Session + Text pair*. That case is what a provider copies.
3. New `packages/agent-runtime-contracts/test/substitution.test.ts` (own test package, mirroring
   `packages/storage/test/package.json`), with no adapter loaded: a sixth protocol resolves and `known()` lists six ids
   in registration order; an unknown id produces `UnknownProtocol` carrying the id and the sorted `known` list.
4. In `plugins/agent-runtimes/test/third-party.protocol.test.ts`: spawn the fixture with
   `binary: process.execPath`, run one real turn through `kernel.invoke(agentRun, { agent: 'fake-cli', wait: true })`
   on a thread holding one message, and assert the posted `Text` is `echo: <prompt>`, the session marker is stored and
   usage was recorded. A third case asserts a plugin whose `protocol` is unknown fails setup with `UnknownProtocol` on
   the kernel diagnostic (`plugin … failed to set up and was excluded`); nothing asserts that tag today.
5. Must keep passing unchanged: `protocols.test.ts`, `protocols-{copilot,opencode,vibe}.test.ts`,
   `external.system.test.ts`, `remote.system.test.ts`, `notification.test.ts`, `accounts.system.test.ts`,
   `plugins/ai-accounts/test/accounts.test.ts`, `plugins/ai-accounts/test/harness-versions.system.test.ts`,
   `plugins/handoff/test/*`, `packages/transport/test/no-node-imports.test.ts`, `apps/cli/test/{chat,headless}.test.ts`.

## Chunk map (disjoint file ownership)

| Chunk | Owns | Order |
| --- | --- | --- |
| C1 contract seam | `packages/agent-runtime-contracts/src/protocols.ts`, `src/index.ts` | first |
| C2 adapter wiring | `plugins/agent-runtimes/src/plugin.ts`, `src/protocols.ts`, `src/index.ts`, `packages/capability-builtins/src/builtins.ts` | after C1 |
| C3 fixture + test kit | `packages/agent-runtime-contracts/test/fixtures/fake-protocol-cli.mjs`, `test/package.json`, `src/testing.ts`, package `exports`, `knip.jsonc` entry for `packages/*/test/fixtures/*.mjs` | parallel with C1/C2 |
| C4 contract substitution test | `packages/agent-runtime-contracts/test/substitution.test.ts` | after C3 |
| C5 adapter end-to-end test | `plugins/agent-runtimes/test/third-party.protocol.test.ts`, `test/harness.ts` | after C2 + C3 |
| C6 gates + docs | `tooling/knip/caps.json`, both `README.md`s, `plugins/agent-runtimes/features.json` (`any-cli`), `plans/work/splits.md` Landed block | last |

Consumer repoint already landed (`plugins/ai-accounts` imports the contract package); verify, do not redo. Files that
stay on the adapter because they need the five CLIs: `packages/capability-builtins/src/builtins.ts:443`,
`packages/runtime/src/builtins.ts:390` (`./notification` publish path), `plugins/handoff/test/harness.ts`,
`acceptance/test/08-thread-runs-on-external-agent-cli.test.ts`, `apps/cli/test/{chat,headless}.test.ts`.

## Risks and gates

1. `export *` from the adapter (`plugins/agent-runtimes/src/index.ts:18`) makes every contract export an adapter
   export, and `tooling/knip/caps.json` keeps `plugins/agent-runtimes dependencies` at 1 with the `exports` row at 0.
   Name the exports instead of the wildcard; `node tooling/knip/main.ts --write` only lowers caps.
2. Gates: `pnpm exec vitest run packages/agent-runtime-contracts/test/ plugins/agent-runtimes/test/ --project unit` (plus
   the `system` project for `external.system.test.ts` and `remote.system.test.ts`), `node --run typecheck`,
   `node --run lint`, `node --run fmt:check`. Never the full suite.
