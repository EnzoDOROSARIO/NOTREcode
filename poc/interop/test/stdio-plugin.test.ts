import { assert, describe, it } from '@effect/vitest'
import { Cause, Context, Effect, Exit, Fiber, FileSystem, Layer, Path } from 'effect'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { NoteRejected, notesCreate, notesPlugin, textSlugify } from '../src/contracts.ts'
import { pythonPaths, pyTextPlugin } from '../src/python-plugins.ts'
import { StdioContractViolation, type StdioConnection, StdioPluginExited } from '../src/stdio-plugin-host.ts'
import { isAlive, platform, pythonSpawnTimeout } from './python.ts'

const scriptWithSuffix = Effect.fn('script copy')(function* (suffix: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const target = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-interop-' }), 'text_plugin.py')
  const source = yield* fs.readFileString((yield* pythonPaths).textPluginScript)
  yield* fs.writeFileString(target, source.replace('SUFFIX = ""', `SUFFIX = "${suffix}"`))

  return target
})

/** What a failed call carries: the two defects the stdio host raises, whichever channel they arrive on. */
type StdioDefect = StdioContractViolation | StdioPluginExited

const isStdioDefect = (value: unknown): value is StdioDefect => value instanceof StdioContractViolation || value instanceof StdioPluginExited

/** The host's own defect out of an exit, or `undefined` when the call succeeded or failed with something else. */
const defectOf = (exit: Exit.Exit<unknown, unknown>): StdioDefect | undefined => {
  if (Exit.isSuccess(exit)) return undefined
  const squashed = Cause.squash(exit.cause)
  return isStdioDefect(squashed) ? squashed : undefined
}

/** Talks to one process directly, bypassing the kernel: reaches an old generation's process after a reload. */
const slugifyOn = (connection: StdioConnection | undefined, text: string) =>
  connection ? connection.call({ method: 'invoke', params: { contribution: 'slugify', input: { text } } }) : Effect.die('plugin never connected')

/** One Python process shared by the tests that neither reload nor kill it. */
class SharedKernel extends Context.Service<SharedKernel, KernelShape>()('SharedKernel') {}
const sharedKernel = Layer.effect(
  SharedKernel,
  Effect.gen(function* () {
    return yield* makeKernel([notesPlugin, pyTextPlugin()])
  }),
).pipe(Layer.provideMerge(platform))

describe.concurrent('stdio JSON-RPC plugin host (Python contributions)', () => {
  it.layer(sharedKernel, { timeout: pythonSpawnTimeout })(it => {
    it.effect('a Python impl replaces the native default and a Python finalize decorates a native impl', () =>
      Effect.gen(function* () {
        const kernel = yield* SharedKernel
        const plan = yield* kernel.explain(textSlugify)
        assert.strictEqual(plan.impl.winner, 'py-text/slugify')
        assert.deepStrictEqual(plan.impl.shadowed, [{ contribution: 'notes/native', lostBecause: 'strength default < normal' }])
        const note = yield* kernel.invoke(notesCreate, { title: 'Héllo Wörld', body: 'a b c', tags: ['B', 'a', ' b'] })
        assert.strictEqual(note.slug, 'hello-world')
        assert.deepStrictEqual(note.tags, ['a', 'b'])
        assert.strictEqual(note.words, 3)
      }),
    )

    it.effect('a typed domain error raised in Python arrives as the operation error class', () =>
      Effect.gen(function* () {
        const kernel = yield* SharedKernel
        const error = yield* Effect.flip(kernel.invoke(notesCreate, { title: 'Spam', body: '', tags: ['SPAM'] }))
        assert.instanceOf(error, NoteRejected)
        assert.include(error instanceof NoteRejected ? error.reason : '', 'remove it and retry')
      }),
    )

    it.effect('output that breaks the contract is caught at the boundary, not passed to callers', () =>
      Effect.gen(function* () {
        const kernel = yield* SharedKernel
        const exit = yield* Effect.exit(kernel.invoke(textSlugify, { text: 'bad output' }))
        const defect = defectOf(exit)
        assert.instanceOf(defect, StdioContractViolation)
        assert.strictEqual(defect instanceof StdioContractViolation ? defect.direction : undefined, 'output')
      }),
    )
  })

  it.live(
    'the subprocess lives exactly as long as the kernel scope',
    () =>
      Effect.gen(function* () {
        let connection: StdioConnection | undefined
        yield* Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* makeKernel([notesPlugin, pyTextPlugin({ onConnected: value => (connection = value) })])
            yield* kernel.invoke(textSlugify, { text: 'x' })
            assert.isTrue(isAlive(connection?.pid ?? -1))
          }),
        )
        assert.isFalse(isAlive(connection?.pid ?? -1))
      }).pipe(Effect.provide(platform)),
    pythonSpawnTimeout,
  )

  it.live(
    'a crashed plugin process fails in-flight and later calls with StdioPluginExited',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let connection: StdioConnection | undefined
          const kernel = yield* makeKernel([notesPlugin, pyTextPlugin({ onConnected: value => (connection = value) })])
          const inflight = yield* Effect.forkChild(kernel.invoke(textSlugify, { text: 'slow' }))
          yield* kernel.invoke(textSlugify, { text: 'await slow' })
          process.kill(connection?.pid ?? -1, 'SIGKILL')
          assert.instanceOf(defectOf(yield* Fiber.await(inflight)), StdioPluginExited)
          assert.instanceOf(defectOf(yield* Effect.exit(kernel.invoke(textSlugify, { text: 'after' }))), StdioPluginExited)
        }),
      ).pipe(Effect.provide(platform)),
    pythonSpawnTimeout,
  )

  it.live(
    'kernel.reload hot-replaces the process make-before-break: in-flight calls finish on the old one',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const connections: Array<StdioConnection> = []
          const onConnected = (connection: StdioConnection) => connections.push(connection)
          const kernel = yield* makeKernel([notesPlugin, pyTextPlugin({ onConnected })])
          const inflight = yield* Effect.forkChild(kernel.invoke(textSlugify, { text: 'slow v1' }))
          yield* kernel.invoke(textSlugify, { text: 'await slow' })
          const info = yield* kernel.reload([notesPlugin, pyTextPlugin({ version: '2.0.0', script: yield* scriptWithSuffix('-v2'), onConnected })])
          assert.strictEqual(info.id, 2)
          const [oldProcess, newProcess] = connections
          assert.notStrictEqual(oldProcess?.pid, newProcess?.pid)
          assert.isTrue(isAlive(oldProcess?.pid ?? -1), 'old process still serves the in-flight call')
          assert.deepStrictEqual(yield* kernel.invoke(textSlugify, { text: 'new call' }), { slug: 'new-call-v2' })
          yield* slugifyOn(oldProcess, 'release')
          assert.deepStrictEqual(yield* Fiber.join(inflight), { slug: 'slow-v1' })
          assert.isFalse(isAlive(oldProcess?.pid ?? -1), 'old process exits once its generation drained')
          assert.isTrue(isAlive(newProcess?.pid ?? -1))
        }),
      ).pipe(Effect.provide(platform)),
    pythonSpawnTimeout,
  )

  it.live(
    'a plugin that fails its handshake is excluded with a diagnostic and native behavior keeps serving',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* makeKernel([notesPlugin, pyTextPlugin()])
          const broken = yield* scriptWithSuffix('')
          yield* FileSystem.FileSystem.use(fs => fs.writeFileString(broken, 'import sys\nsys.exit(3)\n'))
          const info = yield* kernel.reload([notesPlugin, pyTextPlugin({ version: '2.0.0', script: broken })])
          assert.match(info.diagnostics.join('\n'), /py-text failed to set up/)
          assert.deepStrictEqual(yield* kernel.invoke(textSlugify, { text: 'Back To Native' }), { slug: 'back-to-native' })
        }),
      ).pipe(Effect.provide(platform)),
    pythonSpawnTimeout,
  )
})
