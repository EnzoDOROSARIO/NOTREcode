# @maocode/plugin-host

Hot plugin loading for the kernel, with a safety net: every version is kept by content hash, a changed plugin that throws defects during probation is reverted on its own, and any earlier version can be served again, also after a restart. Replaces the retired `poc/hmr` spike; its claims live in this package's tests.

## What it provides

1. `makePluginHost(options)` watches several directories (`sources`, for example the installation's and the project's). Each `*.plugin.ts` file is one plugin module: its default export is a `definePlugin(...)` plugin, and an optional `check` export is an Effect run before the swap. `sourceTrust` gates a source: while it answers `false` (or fails), that directory is not read, hashed, watched or created; nothing about it loads.
2. Operations, contributed by the host's own `plugin-host` plugin, so agents, the CLI and the UI all get them:

   | Operation          | Kind         | What it does                                                                                                                                                                                     |
   | ------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
   | `plugins.history`  | query        | Every load attempt, with its status (`active`, `good`, `rejected`, `reverted`), reason, file hashes and refused contents.                                                                        |
   | `plugins.revert`   | mutation     | `{ to, restoreFiles }` (both required). Serves an earlier entry again. Returns `Reverted` or `Kept`; fails with `RevertUnavailable` (unknown entry, or not in memory and `restoreFiles: false`). |
   | `plugins.outcomes` | subscription | `{ seq, outcome }` for every `Reloaded` / `Unchanged` / `Kept` / `Reverted`. Restarts on each generation and replays the recent ones: deduplicate by `seq`.                                      |

3. The host handle: `reload` (load the files as they are now; never fails, a bad version is `Kept`), `watch` (reload on every change of a trusted source until interrupted), `refreshSources` (re-evaluate `sourceTrust` and reload, so a newly trusted source loads and a revoked one drops without recreating the host), `setSources` (replace the candidate list the runtime offers; pair it with `refreshSources`), `reconfigure({ base?, sources? })` (replace the base plugins and/or the candidate sources and serve the result in one swap: a file change loads like `reload`; with the same files the generation is rebuilt on the new base, strictly; a rejected result restores the previous base and sources and is `Kept` — how the plugin manager enables, disables and configures plugins live), `sources` (the trusted sources served now), `subscribe` (scoped, lossless outcome subscription; subscribe before acting), `history`, `defects` (count per `pluginId@version`).
4. Schemas: `ReloadOutcome` (`Reloaded` with the kernel's `GenerationInfo.changes` and the imported file keys, `Unchanged`, `Kept` with a reason, `Reverted`), `PluginEvent`, `HistoryEntry`, `EntryStatus`, and the `RevertUnavailable` error.

## Use

```ts
import { NodeServices } from '@effect/platform-node'
import { makeKernel } from '@maocode/kernel'
import { makePluginHost } from '@maocode/plugin-host'
import { Effect, Layer } from 'effect'
import * as Digest from 'effect/crypto/Digest'

const program = Effect.gen(function* () {
  const kernel = yield* makeKernel([basePlugin])
  const host = yield* makePluginHost({
    kernel,
    base: [basePlugin],
    sources: [
      { name: 'installation', directory: '/home/me/.maocode/plugins' },
      { name: 'project', directory: '/work/app/.maocode/plugins' },
    ],
    // Wire this to the runtime's trust.status: the project source loads only after a human granted trust.
    sourceTrust: source => (source.name === 'project' ? Effect.succeed(false) : Effect.succeed(true)),
    historyDirectory: '/home/me/.maocode/plugin-history',
    probation: { window: '2 minutes', maxDefects: 3 },
  })
  yield* host.reload
  yield* Effect.forkScoped(host.watch)
  // Later, after `trust.grant`: serve and watch the newly trusted project source in this same host.
  yield* host.refreshSources
})

Effect.runFork(Effect.scoped(program).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto))))
```

A plugin file:

```ts
import { contribute, definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
import { greet } from '../contracts.ts'

/** Optional: runs before the swap; a failure keeps the previous version serving. */
export const check = Effect.void

export default definePlugin({
  id: 'greeter',
  version: '1.0.0',
  setup: Effect.succeed([contribute(greet).impl({ name: 'custom', run: input => Effect.succeed(`hi ${input.name}`) })]),
})
```

## Design decisions

1. **Content-addressed history.** Each file content is stored once as `blobs/<sha256>`; each load attempt is an entry in `history.json` keyed by file (`<source>/<file name>` → hash), written with a temp file and a rename. One history covers all sources. Every history write happens under the host's reload lock.
2. **Plan identity follows content.** A loaded plugin's version is `<declared>+<hash12>`, so an edit that keeps the declared version still shows in `GenerationInfo.changes`, and a pin taken before the edit fails with `PlanDrift` once its generation is released.
3. **Per-file reload.** Modules are cached by `<file key>@<hash>`: a reload imports only files whose content is new to this process and reuses every other module (same instance, same module state). Each import uses a fresh URL; after importing, the file is hashed again, and a module is never cached under content it did not come from (`changed while loading` is `Kept`, and the next file event loads it).
4. **Make-before-break, always.** Import, `check` (default timeout 10 s), duplicate-id check, then `kernel.reload`. The kernel commits a generation without a plugin whose setup failed; the host treats that as a failure and swaps back to the previous plugin set, so an edit never silently drops a plugin. Two files declaring the same plugin id are `Kept`; there is no precedence between sources.
5. **Per-plugin defect attribution.** Each hot plugin's contributions are wrapped (`admit` guard, `prepare`/`finalize` map, `around` wrap, `impl` run, `observe` tap), counting `Cause.hasDies` defects keyed by `id@version`. A defect travels outwards through every contribution, so it is claimed once, by the innermost one it passes; the `next`/`previous` a contribution forwards to is marked foreign, so a decorator is never blamed for a defect thrown by the impl it wraps, even an unmetered base impl. Typed failures never count.
6. **Probation is per plugin and event-driven.** Only plugins whose file changed in a reload are on probation (one fiber per plugin id in a `FiberMap`; a newer edit replaces it). The fiber wakes on a defect-count change or when the window closes, never polls. A condemned plugin alone goes back to the version it replaced (a newly added one is removed); plugins changed in the same reload keep their new version. The first load of a process is its baseline and is not on probation.
7. **Refused contents instead of reverted manifests.** A condemned version, and the on-disk edits a `plugins.revert { restoreFiles: false }` reverted away from, are recorded as `refused` on the entry they left. A reload keeps serving the current version of a file whose disk content is refused (reported as `Kept` until the file changes); `plugins.revert` can still serve it on purpose. Refusals survive restarts.
8. **Revert.** A version whose modules are in memory, or whose files on disk still match, reverts without touching disk. Otherwise `restoreFiles: true` is required. Restoring is transactional: the current files are snapshotted, the target files written, and if import, `check`, setup or the generation fails, the previous files are written back and the outcome is `Kept`, so a directory never holds a version that did not load. Every failed attempt is a `rejected` entry.
9. **A restart on the same files keeps its entry.** The first load of a process reuses the entry the previous process
   left `active` when the manifest is the same (one-shot CLI commands load plugins on every start), and settles it as
   `good` when the files changed, so exactly one entry is `active`.
10. **History reads take the reload lock,** so a caller never sees a swap whose entry is not written yet (a race found in the retired spike).
11. **The recovery operations stay reachable:** if the first load of a process fails, the host still swaps in its own plugin so `plugins.history` and `plugins.revert` work.
12. **Sources are trust-gated, fail closed.** `sourceTrust` is consulted before the history is created, before every reload and before a watcher starts; a rejection (or a failure) drops the source from the history's file list, so it is never read, hashed, watched or created. `setSources` replaces the candidates without I/O and `refreshSources` applies the trusted subset, then reloads; `watch` switches on a `SubscriptionRef` of active sources, so a newly trusted source gets its own `fs.watch` stream and a revoked one stops being watched — how a `trust.grant` in the runtime takes effect without a restart. A source that stops being trusted stops serving: its plugins leave the generation and a revert to an entry that needs its files is refused.

## Relation to the CLI's last known good build

This package is the plugin-level fallback: one hot plugin file goes back to its previous version while the process keeps
running. When the CLI build itself cannot start, nothing here can run; the process-level fallback is `mao lkg` /
`mao-lkg`, a pinned, health-gated CLI build that uses the same home and therefore the same plugin history. How the two
compose: [apps/cli/README.md](../../apps/cli/README.md#last-known-good-build).

## Tests

`pnpm exec vitest run packages/plugin-host`: 16 in-process tests. The watcher test re-applies its edit until an outcome arrives (skipping `Unchanged`), because `fs.watch` gives no ready signal; its ticker fixture is a live subscription (one element plus a never-ending tail), since the kernel completes a restart subscription whose stream ends. Mutation checks done while porting: removing the history lock, the version stamp, the transactional write-back, the module cache, the foreign marking, the claim deduplication, or restricting probation to changed plugins each makes at least one test fail. `test/trust.test.ts` covers an untrusted source never loading or watching, a grant loading and watching it live, a revoke dropping it, and a failing trust predicate counting as untrusted.

## Open

1. **Node never unloads ES modules.** Every imported version stays in memory for the life of the process (that is also what makes an in-process revert free). Unloading needs each generation's hot modules loaded in a worker that is terminated when the generation retires; that changes how contributions are called (across a worker boundary) and stays open.
2. **Setup failures are detected after the swap.** The kernel commits a generation that excluded a failing plugin, then the host swaps back: for that moment the plugin is missing. A kernel option to reject a generation when a listed plugin fails its setup would remove the window.
3. **Attribution limits.** A defect thrown by an unmetered (base) contribution that is reached through `Kernel.invoke` from inside a hot contribution, rather than through `next`, is charged to the calling hot plugin. Defects in a stream after its first element are charged when the stream fails, not per element. Contribution ids on failures (a kernel change) would make attribution exact.
4. **Source precedence.** Two sources defining the same plugin id are rejected; an override rule (project shadows installation) is undecided.
5. **Probation passing is not recorded.** An entry is `good` once superseded without condemnation; a separate "survived probation" mark and outcome could be added if a UI needs it.
6. **History grows without bound;** blobs and entries are never pruned.
