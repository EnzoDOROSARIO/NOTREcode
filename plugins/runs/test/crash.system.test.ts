import { assert, layer } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Clock, Context, Effect, Layer, Path, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { recoverRuns } from '../src/index.ts'
import { clockAhead, fileLines, platform, restart, scratch } from './fixtures.ts'

const WorkerEvent = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  key: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.String),
})
type WorkerEvent = typeof WorkerEvent.Type
const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkerEvent))

type Scenario = 'before-b' | 'after-a'

/** `ChildProcessHandle.exitCode` reports a signal death as a failure whose cause names the signal. */
const signalOf = (cause: unknown) => /signal: '(SIG[A-Z0-9]+)'/.exec(String(cause))?.[1] ?? null

/**
 * One real OS process for the file: it starts every scenario's run on its own journal and is SIGKILLed once each run
 * reached its crash point. No finalizers, no flush: a crash. Each test recovers its journal in this process.
 */
class CrashedWorker extends Context.Service<
  CrashedWorker,
  {
    readonly signal: string | null
    readonly eventsOf: (scenario: Scenario) => ReadonlyArray<WorkerEvent>
    readonly files: (scenario: Scenario) => { readonly db: string; readonly file: string }
  }
>()('CrashedWorker') {
  static readonly layer = Layer.effect(
    CrashedWorker,
    Effect.gen(function* () {
      const path = yield* Path.Path
      const files = { 'before-b': yield* scratch, 'after-a': yield* scratch }
      const commands = [
        { id: 'before-b', ...files['before-b'], lines: ['A', 'B'], pauseBefore: 'B' },
        { id: 'after-a', ...files['after-a'], lines: ['A', 'B'], pauseAfter: 'A' },
      ]
      const worker = yield* path.fromFileUrl(new URL('run-worker.ts', import.meta.url))
      const events: Array<WorkerEvent> = []
      const signal = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* ChildProcess.make(process.execPath, ['--disable-warning=ExperimentalWarning', worker], {
            stdin: { stream: Stream.encodeText(Stream.fromIterable(commands.map(command => `${JSON.stringify(command)}\n`))) },
            stderr: 'inherit',
          })
          const pending = new Set(commands.map(command => command.id))
          yield* handle.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.mapEffect(line => decodeEvent(line)),
            Stream.runForEach(event =>
              Effect.gen(function* () {
                events.push(event)
                if (event.type === 'paused' && pending.delete(event.id) && pending.size === 0) yield* handle.kill({ killSignal: 'SIGKILL' })
              }),
            ),
          )
          const exit = yield* Effect.result(handle.exitCode)

          return exit._tag === 'Success' ? null : signalOf(exit.failure.cause)
        }),
      )

      return { signal, eventsOf: scenario => events.filter(event => event.id === scenario), files: scenario => files[scenario] }
    }),
  ).pipe(Layer.provideMerge(platform))
}

const appended = (events: ReadonlyArray<WorkerEvent>) => events.filter(event => event.type === 'appended').map(event => `${event.key}:${event.outcome}`)

/**
 * Recovers the journal at boot of a fresh kernel, like the runtime does, and lists what that lifetime appended. The
 * killed worker's lease is still live at first, so recovery leaves the run; past the lease (default 15 s) it takes it.
 */
const recover = (db: string) =>
  restart({
    db,
    use: session =>
      Effect.gen(function* () {
        const early = yield* recoverRuns().pipe(Effect.provideService(Kernel, session.kernel))
        assert.deepStrictEqual([early.resumed, early.leased.map(lease => lease.runId)], [[], ['run-1']], 'the crashed driver still held its lease')
        const report = yield* recoverRuns().pipe(Effect.provideService(Kernel, session.kernel), Effect.provideService(Clock.Clock, yield* clockAhead(15_001)))

        return { report, appended: session.appended() }
      }),
  })

/** Boots Node, the kernel and sqlite in a child: longer than the 2 s default, still one process for the file. */
layer(CrashedWorker.layer, { concurrent: true, excludeTestServices: true, timeout: '10 seconds' })('durable runs across a SIGKILL', it => {
  it.effect('kill -9 after activity A committed: the next boot skips A, runs B, and A happened once', () =>
    Effect.gen(function* () {
      const crashed = yield* CrashedWorker
      const files = crashed.files('before-b')
      assert.strictEqual(crashed.signal, 'SIGKILL')
      assert.deepStrictEqual(appended(crashed.eventsOf('before-b')), ['A:appended'])

      const recovered = yield* recover(files.db)
      assert.deepStrictEqual(recovered.appended, ['B:appended'])
      assert.deepStrictEqual(
        recovered.report.resumed.map(run => run.state),
        ['completed'],
      )
      assert.deepStrictEqual(yield* fileLines(files.file), ['run-1/line:A\tA', 'run-1/line:B\tB'])
    }),
  )

  it.effect('kill -9 between a side effect and its journal commit: A re-runs with its idempotency key and reconciles', () =>
    Effect.gen(function* () {
      const crashed = yield* CrashedWorker
      const files = crashed.files('after-a')
      assert.deepStrictEqual(appended(crashed.eventsOf('after-a')), ['A:appended'])

      const recovered = yield* recover(files.db)
      assert.deepStrictEqual(recovered.appended, ['A:reconciled', 'B:appended'])
      assert.deepStrictEqual(yield* fileLines(files.file), ['run-1/line:A\tA', 'run-1/line:B\tB'])
    }),
  )
})
