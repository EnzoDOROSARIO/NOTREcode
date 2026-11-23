import {
  contribute,
  contributeEach,
  defineOperation,
  definePlugin,
  type GenerationInfo,
  type GenerationRejected,
  type KernelShape,
  type Plugin,
} from '@maocode/kernel'
import {
  Cause,
  type Duration,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  type PlatformError,
  PubSub,
  Ref,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from 'effect'
import { HistoryEntry, makePluginHistory, type Snapshot } from './plugin-history.ts'

export class PluginImportFailed extends Schema.TaggedError<PluginImportFailed>()('PluginImportFailed', {
  file: Schema.String,
  message: Schema.String,
}) {}

export class RevertUnavailable extends Schema.TaggedError<RevertUnavailable>()('RevertUnavailable', {
  id: Schema.Number,
  reason: Schema.String,
}) {}

export type ReloadOutcome =
  | { readonly _tag: 'Reloaded'; readonly entry: number; readonly generation: number; readonly millis: number; readonly changes: GenerationInfo['changes'] }
  | { readonly _tag: 'Unchanged'; readonly entry: number }
  | { readonly _tag: 'Kept'; readonly entry?: number; readonly generation: number; readonly reason: string }
  | { readonly _tag: 'Reverted'; readonly from: number; readonly to: number; readonly generation: number; readonly reason: string }

export const pluginsHistory = defineOperation({
  id: 'plugins.history',
  kind: 'query',
  description: 'List every plugin version this installation loaded, with its status.',
  input: Schema.Struct({}),
  output: Schema.Array(HistoryEntry),
})

export const pluginsRevert = defineOperation({
  id: 'plugins.revert',
  kind: 'mutation',
  description: 'Serve a previous plugin version again. Runs only when the user asked. restoreFiles overwrites the plugin files on disk.',
  input: Schema.Struct({ to: Schema.Number, restoreFiles: Schema.Boolean }),
  output: Schema.Struct({ generation: Schema.Number, entry: Schema.Number }),
  error: RevertUnavailable,
})

export interface HotPluginsOptions {
  readonly kernel: KernelShape
  /** Directory of `*.plugin.ts` modules that hot reload. */
  readonly directory: string
  /** Where versions and the load history are kept. */
  readonly historyDirectory: string
  /** Plugins that never reload (contracts, defaults). */
  readonly base: ReadonlyArray<Plugin>
  /** A new version that throws this many defects within `window` is reverted automatically. */
  readonly probation?: { readonly window: Duration.Input; readonly maxDefects: number }
}

const isPluginFile = (name: string) => name.endsWith('.plugin.ts')

const isPlugin = (value: unknown): value is Plugin => typeof value === 'object' && value !== null && 'id' in value && 'version' in value && 'setup' in value

/**
 * Hot plugin loading with a safety net. Every attempt is recorded by content hash, so any version that once served
 * can be served again: in-process from the modules still in memory, or after a restart by restoring its files.
 */
export const makeHotPlugins = (options: HotPluginsOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const history = yield* makePluginHistory(options.historyDirectory)
    const kernel = options.kernel
    const lock = yield* Semaphore.make(1)
    /** Modules already imported, by manifest. Node never unloads them, so reverting to one costs no import. */
    const loaded = new Map<string, ReadonlyArray<Plugin>>()
    const active = yield* Ref.make<Option.Option<HistoryEntry>>(Option.none())
    const defects = yield* SubscriptionRef.make(0)
    /** Every outcome, including automatic reverts, for UIs and tests to follow. */
    const outcomes = yield* PubSub.unbounded<ReloadOutcome>()
    const probationFiber = yield* Ref.make<Option.Option<Fiber.Fiber<unknown, unknown>>>(Option.none())

    const importSnapshot = (snapshot: Snapshot) =>
      Effect.forEach(
        Object.keys(snapshot.files).sort(),
        name =>
          Effect.gen(function* () {
            const url = `${(yield* Effect.orDie(path.toFileUrl(path.join(options.directory, name)))).href}?v=${snapshot.files[name]}`
            const module: { readonly default?: unknown } = yield* Effect.tryPromise({
              try: () => import(url),
              catch: error => new PluginImportFailed({ file: name, message: error instanceof Error ? error.message : String(error) }),
            })
            const plugin = module.default
            if (!isPlugin(plugin)) return yield* new PluginImportFailed({ file: name, message: 'default export is not a plugin' })
            // The kernel's plan identity names plugins by version; an edit that keeps the declared version is still new behavior.
            const version = `${plugin.version}+${snapshot.files[name]?.slice(0, 12) ?? ''}`
            return plugin.operations
              ? { id: plugin.id, version, operations: plugin.operations, setup: plugin.setup }
              : { id: plugin.id, version, setup: plugin.setup }
          }),
        { concurrency: 'unbounded' },
      )

    const systemPlugin = definePlugin({
      id: 'plugin-history',
      version: '1.0.0',
      operations: [pluginsHistory, pluginsRevert],
      setup: Effect.succeed([
        // Read under the lock so a caller never sees a swap whose history entry is not written yet.
        contribute(pluginsHistory).impl({ name: 'disk', run: () => lock.withPermit(history.read).pipe(Effect.orDie) }),
        contribute(pluginsRevert).impl({
          name: 'disk',
          run: input =>
            revert(input.to, { restoreFiles: input.restoreFiles, reason: 'requested' }).pipe(
              Effect.map(outcome => ({ generation: outcome.generation, entry: outcome.to })),
              Effect.catchTag('PluginImportFailed', error => Effect.fail(new RevertUnavailable({ id: input.to, reason: `${error.file}: ${error.message}` }))),
              Effect.catchTag('GenerationRejected', error =>
                Effect.fail(new RevertUnavailable({ id: input.to, reason: error.errors.map(each => each.message).join('; ') })),
              ),
              Effect.catchTag(['PlatformError', 'SchemaError'], error => Effect.die(error)),
            ),
        }),
        // Defects (thrown exceptions, bugs) are the signal that a version is broken; typed failures are normal behavior.
        contributeEach({
          select: operation => operation.id !== pluginsRevert.id && operation.id !== pluginsHistory.id,
          build: () => ({
            phase: 'around',
            name: 'defect-meter',
            band: 'outermost',
            wrap: next => input => {
              const run = next(input)
              const count = (cause: Cause.Cause<unknown>) => (Cause.hasDies(cause) ? SubscriptionRef.update(defects, n => n + 1) : Effect.void)
              return Effect.isEffect(run) ? Effect.onError(run, count) : Stream.onError(run, count)
            },
          }),
        }),
      ]),
    })

    const swapTo = (plugins: ReadonlyArray<Plugin>) => kernel.reload([...options.base, systemPlugin, ...plugins])

    const startProbation = (entry: HistoryEntry) =>
      Effect.gen(function* () {
        yield* SubscriptionRef.set(defects, 0)
        const previous = yield* Ref.get(probationFiber)
        const self = yield* Effect.fiberId
        // An automatic revert starts the next probation from inside the previous one; never interrupt yourself.
        if (Option.isSome(previous) && previous.value.id !== self) yield* Fiber.interrupt(previous.value)
        const probation = options.probation
        if (!probation) return yield* history.mark(entry.id, 'good')
        const tooManyDefects = SubscriptionRef.changes(defects).pipe(
          Stream.filter(count => count >= probation.maxDefects),
          Stream.runHead,
        )
        const watch = Effect.raceFirst(Effect.as(tooManyDefects, true), Effect.as(Effect.sleep(probation.window), false)).pipe(
          Effect.flatMap(condemned =>
            condemned
              ? Effect.flatMap(lastGood(entry.id), fallback =>
                  Option.isNone(fallback)
                    ? Effect.void
                    : Effect.flatMap(
                        revert(fallback.value.id, { restoreFiles: false, reason: `${probation.maxDefects} defects during probation`, revertedEntry: entry.id }),
                        outcome => PubSub.publish(outcomes, outcome),
                      ),
                )
              : lock.withPermit(history.mark(entry.id, 'good')),
          ),
        )
        yield* Ref.set(probationFiber, Option.some(yield* Effect.forkDetach(Effect.ignore(watch))))
      })

    const lastGood = (except: number) =>
      Effect.map(history.read, entries =>
        Option.fromNullishOr(entries.findLast(entry => entry.id !== except && (entry.status === 'good' || entry.status === 'active'))),
      )

    const activate = (entry: Omit<HistoryEntry, 'id' | 'at' | 'status'>) =>
      Effect.gen(function* () {
        const previous = yield* Ref.get(active)
        if (Option.isSome(previous) && previous.value.status === 'active') yield* history.mark(previous.value.id, 'good')
        const created = yield* history.append({ ...entry, status: 'active' })
        yield* Ref.set(active, Option.some(created))
        yield* startProbation(created)
        return created
      })

    const reload: Effect.Effect<ReloadOutcome, never, never> = lock.withPermit(
      Effect.gen(function* () {
        const started = performance.now()
        const names = (yield* fs.readDirectory(options.directory)).filter(isPluginFile)
        const snapshot = yield* history.snapshot(options.directory, names)
        const current = yield* Ref.get(active)
        if (Option.isSome(current) && current.value.manifest === snapshot.manifest)
          return { _tag: 'Unchanged', entry: current.value.id } satisfies ReloadOutcome
        const knownBad = (yield* history.read).findLast(entry => entry.manifest === snapshot.manifest && entry.status === 'reverted')
        const generation = (yield* kernel.generation).id
        if (knownBad)
          return {
            _tag: 'Kept',
            entry: knownBad.id,
            generation,
            reason: `version ${knownBad.id} was reverted: ${knownBad.reason ?? ''}`,
          } satisfies ReloadOutcome
        const attempt = yield* Effect.result(
          Effect.gen(function* () {
            const plugins = loaded.get(snapshot.manifest) ?? (yield* importSnapshot(snapshot))
            const info = yield* swapTo(plugins)
            loaded.set(snapshot.manifest, plugins)
            return info
          }),
        )
        if (attempt._tag === 'Failure') {
          const reason =
            attempt.failure._tag === 'PluginImportFailed'
              ? `${attempt.failure.file}: ${attempt.failure.message}`
              : attempt.failure.errors.map(error => error.message).join('; ')
          const rejected = yield* history.append({ manifest: snapshot.manifest, files: snapshot.files, status: 'rejected', reason })
          return { _tag: 'Kept', entry: rejected.id, generation, reason } satisfies ReloadOutcome
        }
        const entry = yield* activate({ manifest: snapshot.manifest, files: snapshot.files, generation: attempt.success.id })
        return {
          _tag: 'Reloaded',
          entry: entry.id,
          generation: attempt.success.id,
          millis: performance.now() - started,
          changes: attempt.success.changes,
        } satisfies ReloadOutcome
      }).pipe(Effect.orDie),
    )

    const revert = (
      to: number,
      revertOptions: { readonly restoreFiles: boolean; readonly reason: string; readonly revertedEntry?: number },
    ): Effect.Effect<
      Extract<ReloadOutcome, { readonly _tag: 'Reverted' }>,
      RevertUnavailable | PluginImportFailed | GenerationRejected | PlatformError.PlatformError | Schema.SchemaError
    > =>
      lock.withPermit(
        Effect.gen(function* () {
          const target = yield* history.find(to)
          if (Option.isNone(target)) return yield* new RevertUnavailable({ id: to, reason: 'no such version' })
          const snapshot = { manifest: target.value.manifest, files: target.value.files }
          const cached = loaded.get(snapshot.manifest)
          if (!cached && !revertOptions.restoreFiles)
            return yield* new RevertUnavailable({ id: to, reason: 'not loaded in this process; pass restoreFiles to write it back to disk' })
          if (revertOptions.restoreFiles) yield* history.restore(options.directory, snapshot.files, isPluginFile)
          const plugins = cached ?? (yield* importSnapshot(snapshot))
          const info = yield* swapTo(plugins)
          loaded.set(snapshot.manifest, plugins)
          const current = yield* Ref.get(active)
          const from = revertOptions.revertedEntry ?? (Option.isSome(current) ? current.value.id : to)
          yield* history.mark(from, 'reverted', revertOptions.reason)
          if (Option.isSome(current)) yield* Ref.set(active, Option.some({ ...current.value, status: 'reverted' }))
          const entry = yield* activate({ manifest: snapshot.manifest, files: snapshot.files, generation: info.id })
          return { _tag: 'Reverted', from, to: entry.id, generation: info.id, reason: revertOptions.reason } as const
        }),
      )

    /** Plugin file changes, coalesced: an editor save often fires several events. */
    const watch = fs.watch(options.directory).pipe(
      Stream.filter(event => isPluginFile(path.basename(event.path))),
      Stream.debounce('30 millis'),
      Stream.mapEffect(() => Effect.tap(reload, outcome => PubSub.publish(outcomes, outcome))),
      Stream.orDie,
    )

    return { reload, revert, watch, history: lock.withPermit(history.read), defects: SubscriptionRef.get(defects), events: Stream.fromPubSub(outcomes) }
  })

export type HotPlugins = Effect.Success<ReturnType<typeof makeHotPlugins>>
