import { watch } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { KernelShape, Plugin } from '@maocode/kernel'
import { Effect, Queue, Schema, Stream } from 'effect'

export class PluginImportFailed extends Schema.TaggedError<PluginImportFailed>()('PluginImportFailed', {
  file: Schema.String,
  message: Schema.String,
}) {}

export type ReloadOutcome =
  | { readonly _tag: 'Reloaded'; readonly generation: number; readonly plugins: ReadonlyArray<string>; readonly millis: number }
  | { readonly _tag: 'Kept'; readonly generation: number; readonly reason: string }

const isPlugin = (value: unknown): value is Plugin => typeof value === 'object' && value !== null && 'id' in value && 'version' in value && 'setup' in value

/**
 * Imports every `*.plugin.ts` in `directory`. The query string busts Node's ESM cache, so an edited file is
 * evaluated again; the kernel then decides whether the new set is a valid generation.
 */
const importPlugins = (directory: string) =>
  Effect.gen(function* () {
    const files = (yield* Effect.promise(() => readdir(directory))).filter(file => file.endsWith('.plugin.ts')).sort()
    return yield* Effect.forEach(
      files,
      file =>
        Effect.gen(function* () {
          const path = join(directory, file)
          const version = (yield* Effect.promise(() => stat(path))).mtimeMs
          const module: { readonly default?: unknown } = yield* Effect.tryPromise({
            try: () => import(`${pathToFileURL(path).href}?v=${version}`),
            catch: error => new PluginImportFailed({ file, message: error instanceof Error ? error.message : String(error) }),
          })
          if (!isPlugin(module.default)) return yield* new PluginImportFailed({ file, message: 'default export is not a plugin' })
          return module.default
        }),
      { concurrency: 'unbounded' },
    )
  })

/** One reload attempt: a broken file or an invalid generation keeps the current generation serving. */
export const reloadFrom = (kernel: KernelShape, directory: string, base: ReadonlyArray<Plugin>) =>
  Effect.gen(function* () {
    const started = performance.now()
    const imported = yield* Effect.result(importPlugins(directory))
    const current = yield* kernel.generation
    if (imported._tag === 'Failure')
      return { _tag: 'Kept', generation: current.id, reason: `${imported.failure.file}: ${imported.failure.message}` } satisfies ReloadOutcome
    const reloaded = yield* Effect.result(kernel.reload([...base, ...imported.success]))
    if (reloaded._tag === 'Failure') {
      return { _tag: 'Kept', generation: current.id, reason: reloaded.failure.errors.map(error => error.message).join('; ') } satisfies ReloadOutcome
    }
    return {
      _tag: 'Reloaded',
      generation: reloaded.success.id,
      plugins: reloaded.success.plugins.map(plugin => plugin.id),
      millis: performance.now() - started,
    } satisfies ReloadOutcome
  })

/** File changes, coalesced: an editor's save often fires several events. */
const changes = (directory: string) =>
  Stream.callback<void>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => watch(directory, () => Queue.offerUnsafe(queue, undefined))),
      watcher => Effect.sync(() => watcher.close()),
    ),
  ).pipe(Stream.debounce('30 millis'))

export const watchPlugins = (kernel: KernelShape, directory: string, base: ReadonlyArray<Plugin>) =>
  changes(directory).pipe(Stream.mapEffect(() => reloadFrom(kernel, directory, base)))
