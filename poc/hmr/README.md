# PoC: server-side plugin hot reload

Proves **P09** (dynamic lifecycle) and the user's HMR requirement for server plugin code. The web PoC (`poc/web-hmr`) covers the frontend side.

## What it shows

[plugin-loader.ts](src/plugin-loader.ts) watches a directory of `*.plugin.ts` modules, re-imports them with a cache-busting query, and asks the kernel for a new generation. The [test](test/hmr.test.ts) edits a plugin file on disk while work is running:

1. The edit is live in **49 ms** from `writeFile` to the new generation serving (the reload itself takes 5 ms; most of the rest is the 30 ms debounce). Budget: 500 ms.
2. An in-flight call that started before the edit finishes on the old code (`hi old`).
3. A live subscription (`onGenerationChange: 'restart'`) resubscribes on the new generation and emits the new behavior (`tick (v2)`) without the consumer reconnecting.
4. A broken edit (syntax error) is reported as `Kept` with the reason, and the last good generation keeps serving.

Contracts live in a stable module that never reloads ([contracts.ts](src/contracts.ts)), so operation identity survives every generation.

## Run

```sh
pnpm exec vitest run poc/hmr
```

## Limitations and follow-ups

1. **Node never unloads ES modules.** Each cache-busted import keeps the old module in memory. Fine for a dev session, a leak for a long-lived server with frequent edits. Options: load plugins in a `worker_threads` worker per generation (unload by terminating), or `vm.SourceTextModule` with a per-generation context.
2. All plugin files in the directory reload together. Per-file reload only needs the loader to keep the other modules' last imports.
3. A plugin that changes a contract (operation schema) needs the contract module to reload too; that is a migration, not HMR. Open question: version contracts and reject in-place schema changes for operations with durable runs.
