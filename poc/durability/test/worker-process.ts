import { Effect, FileSystem, Path, type PlatformError, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import type { WorkerMessage } from '../src/worker-events.ts'

const workerPath = (relative: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return yield* path.fromFileUrl(new URL(relative, import.meta.url))
  })
export const journalWorker = workerPath('../src/run-worker.ts')
export const workflowWorker = workerPath('../src/workflow-spike/workflow-worker.ts')

const WorkerEvent = Schema.StructWithRest(Schema.Struct({ id: Schema.String, type: Schema.String }), [Schema.Record(Schema.String, Schema.Unknown)])
export type WorkerEvent = typeof WorkerEvent.Type
const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkerEvent))

/** One command for the worker's stdin; `stopAt` is the event after which this command needs nothing more. */
export interface WorkerCommand {
  readonly command: { readonly id: string } & WorkerMessage
  readonly stopAt: (event: WorkerEvent) => boolean
}

export interface WorkerRun {
  readonly eventsOf: (id: string) => ReadonlyArray<WorkerEvent>
  readonly signal: ChildProcess.Signal | null
}

/** `ChildProcessHandle.exitCode` reports a signal death as a `PlatformError` whose cause names the signal. */
const signalOf = (cause: unknown): ChildProcess.Signal | null => {
  const name = /signal: '(SIG[A-Z0-9]+)'/.exec(String(cause))?.[1]
  return name === 'SIGKILL' || name === 'SIGTERM' || name === 'SIGINT' ? name : null
}

/**
 * Runs every command concurrently in one fresh Node process and sends SIGKILL as soon as each command
 * printed its `stopAt` event: no finalizers, no flush, the same as a crash.
 */
export const crashWorker = (options: {
  readonly worker: Effect.Effect<string, PlatformError.BadArgument, Path.Path>
  readonly commands: ReadonlyArray<WorkerCommand>
}) =>
  Effect.gen(function* () {
    const lines = options.commands.map(entry => `${JSON.stringify(entry.command)}\n`)
    const handle = yield* ChildProcess.make(process.execPath, ['--disable-warning=ExperimentalWarning', yield* options.worker], {
      stdin: { stream: Stream.encodeText(Stream.fromIterable(lines)) },
      stderr: 'inherit',
    })
    const events: Array<WorkerEvent> = []
    const pending = new Set(options.commands.map(entry => entry.command.id))
    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.mapEffect(line => decodeEvent(line)),
      Stream.runForEach(event =>
        Effect.gen(function* () {
          events.push(event)
          const stopped = options.commands.some(entry => entry.command.id === event.id && entry.stopAt(event)) && pending.delete(event.id)
          if (stopped && pending.size === 0) yield* handle.kill({ killSignal: 'SIGKILL' })
        }),
      ),
    )
    const exit = yield* Effect.result(handle.exitCode)
    const run: WorkerRun = {
      eventsOf: id => events.filter(event => event.id === id),
      signal: exit._tag === 'Success' ? null : signalOf(exit.failure.cause),
    }
    return run
  }).pipe(Effect.scoped, Effect.withSpan('worker run', { attributes: { commands: options.commands.length } }))

export const scratchDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-durability-' })
})

export const fileLines = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(path))) return []
    return (yield* fs.readFileString(path)).split('\n').filter(line => line.length > 0)
  })
