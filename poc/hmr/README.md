# PoC: server plugin hot reload with version history and revert

Proves **P09** (dynamic lifecycle) and the user's HMR requirement: hot reload should just work, and when a version really misbehaves, getting back to a working one is automatic or one call away. The web PoC (`poc/web-hmr`) covers the frontend.

## What it shows

[hot-plugins.ts](src/hot-plugins.ts) watches a directory of `*.plugin.ts` files. [plugin-history.ts](src/plugin-history.ts) stores every version by content hash. Both use Effect `FileSystem`, `Path` and `effect/crypto` `Digest`; nothing imports `node:*`.

1. **Hot reload.** A saved edit is serving within about 60 ms. In-flight calls finish on the old code, live subscriptions restart on the new code, and a file that fails to import is rejected while the last good version keeps serving.
2. **Automatic version history.** Every load attempt becomes an entry (`active`, `good`, `rejected` or `reverted`) holding the hash of each file. File contents are kept once each under `blobs/<sha256>`. Saving the same content again is a no-op.
3. **Auto-revert.** A new version is on probation for a set window. If it throws enough _defects_ (bugs, not typed failures such as a denied call) during the window, the loader swaps back to the last good version and marks the new one `reverted` with the reason. Re-saving that exact content is refused until the file changes. The files on disk are not touched, so the developer can fix the code.
4. **Revert on demand,** through two operations: `plugins.history` (query) and `plugins.revert { to, restoreFiles }` (mutation). Agents, the CLI and the UI all get them. A revert to a version loaded in this process reuses its modules already in memory. After a restart, `restoreFiles: true` writes that version's files back to disk and loads them.

5. **Plan identity follows content.** The loader stamps each hot plugin's version with its file hash (`<declared>+<hash>`), because the kernel's plan identity names plugins by `id@version`: an edit that keeps the declared version is still reported in `Reloaded.changes` (the kernel's `GenerationInfo.changes`) and a pin taken before the edit fails with `PlanDrift` once its generation is released, instead of silently running the edited code.

## Run

```sh
pnpm exec vitest run poc/hmr
```

Verified: 4/4 pass. Without the version stamp, the plan-identity test fails (`changed: []`). With the defect check disabled, the auto-revert test fails, so the test proves something.

## Limitations

1. Node never unloads ES modules, so each version stays in memory for the life of the process. Fix later by loading each generation in a worker that is terminated when the generation retires.
2. Probation counts defects across all operations, so a defect in an unrelated plugin during the window counts too. A per-plugin attribution needs contribution ids on failures (a kernel change).
3. No pre-swap smoke test yet: a plugin could ship a `check` effect that the loader runs before swapping.
4. All plugin files in the directory version together as one manifest, which keeps reverts consistent across interdependent plugins.
