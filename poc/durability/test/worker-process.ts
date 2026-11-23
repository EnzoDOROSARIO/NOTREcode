import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

const workerPath = (relative: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return yield* path.fromFileUrl(new URL(relative, import.meta.url))
  })
export const journalWorker = workerPath('../src/run-worker.ts')
export const workflowWorker = workerPath('../src/workflow-spike/workflow-worker.ts')

const WorkerEvent = Schema.StructWithRest(Schema.Struct({ type: Schema.String }), [Schema.Record(Schema.String, Schema.Unknown)])
export type WorkerEvent = typeof WorkerEvent.Type
const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkerEvent))

export interface WorkerRun {
  readonly events: ReadonlyArray<WorkerEvent>
  readonly signal: ChildProcess.Signal | null
  readonly code: number | null
}

/** `ChildProcessHandle.exitCode` reports a signal death as a `PlatformError` whose cause names the signal. */
const signalOf = (cause: unknown): ChildProcess.Signal | null => {
  const name = /signal: '(SIG[A-Z0-9]+)'/.exec(String(cause))?.[1]
  return name === 'SIGKILL' || name === 'SIGTERM' || name === 'SIGINT' ? name : null
}

/**
 * Runs the worker in a fresh Node process. With `killOn`, sends SIGKILL as soon as a matching event is
 * printed: no finalizers, no flush, the same as a crash.
 */
export const runWorker = (args: ReadonlyArray<string>, killOn?: (event: WorkerEvent) => boolean, worker = journalWorker) =>
  Effect.gen(function* () {
    const command = ChildProcess.make(process.execPath, ['--disable-warning=ExperimentalWarning', yield* worker, ...args], {
      stdin: 'ignore',
      stderr: 'inherit',
    })
    const handle = yield* command
    const events: Array<WorkerEvent> = []
    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.mapEffect(line => decodeEvent(line)),
      Stream.runForEach(event =>
        Effect.gen(function* () {
          events.push(event)
          if (killOn?.(event)) yield* handle.kill({ killSignal: 'SIGKILL' })
        }),
      ),
    )
    const exit = yield* Effect.result(handle.exitCode)
    return exit._tag === 'Success' ? { events, signal: null, code: exit.success } : { events, signal: signalOf(exit.failure.cause), code: null }
  }).pipe(Effect.scoped, Effect.withSpan('worker run', { attributes: { args: args.length } }))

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
