import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, Fiber } from 'effect'
import { makeKernel } from '@maocode/kernel'
import { NoteRejected, notesCreate, notesPlugin, textSlugify } from '../src/contracts.ts'
import { pyTextPlugin, textPluginScript } from '../src/python-plugins.ts'
import { StdioContractViolation, type StdioConnection, StdioPluginExited } from '../src/stdio-plugin-host.ts'
import { isAlive } from './python.ts'

const scriptWithSuffix = (suffix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), 'maocode-interop-'))
  const path = join(directory, 'text_plugin.py')
  writeFileSync(path, readFileSync(textPluginScript, 'utf8').replace('SUFFIX = ""', `SUFFIX = "${suffix}"`))
  return path
}

const defectOf = (exit: Exit.Exit<unknown, unknown>): unknown => (Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined)

describe('stdio JSON-RPC plugin host (Python contributions)', () => {
  it.live('a Python impl replaces the native default and a Python finalize decorates a native impl', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([notesPlugin, pyTextPlugin()])
        const plan = yield* kernel.explain(textSlugify)
        assert.strictEqual(plan.impl.winner, 'py-text/slugify')
        assert.deepStrictEqual(plan.impl.shadowed, [{ contribution: 'notes/native', lostBecause: 'strength default < normal' }])
        const note = yield* kernel.invoke(notesCreate, { title: 'Héllo Wörld', body: 'a b c', tags: ['B', 'a', ' b'] })
        assert.strictEqual(note.slug, 'hello-world')
        assert.deepStrictEqual(note.tags, ['a', 'b'])
        assert.strictEqual(note.words, 3)
      }),
    ),
  )

  it.live('a typed domain error raised in Python arrives as the operation error class', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([notesPlugin, pyTextPlugin()])
        const error = yield* Effect.flip(kernel.invoke(notesCreate, { title: 'Spam', body: '', tags: ['SPAM'] }))
        assert.instanceOf(error, NoteRejected)
        assert.include(error instanceof NoteRejected ? error.reason : '', 'remove it and retry')
      }),
    ),
  )

  it.live('output that breaks the contract is caught at the boundary, not passed to callers', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([notesPlugin, pyTextPlugin()])
        const exit = yield* Effect.exit(kernel.invoke(textSlugify, { text: 'bad output' }))
        const defect = defectOf(exit)
        assert.instanceOf(defect, StdioContractViolation)
        assert.strictEqual(defect instanceof StdioContractViolation ? defect.direction : undefined, 'output')
      }),
    ),
  )

  it.live('the subprocess lives exactly as long as the kernel scope', () =>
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
    }),
  )

  it.live('a crashed plugin process fails in-flight and later calls with StdioPluginExited', () =>
    Effect.scoped(
      Effect.gen(function* () {
        let connection: StdioConnection | undefined
        const kernel = yield* makeKernel([notesPlugin, pyTextPlugin({ onConnected: value => (connection = value) })])
        const inflight = yield* Effect.forkChild(kernel.invoke(textSlugify, { text: 'slow' }))
        yield* Effect.sleep(50)
        process.kill(connection?.pid ?? -1, 'SIGKILL')
        assert.instanceOf(defectOf(yield* Fiber.await(inflight)), StdioPluginExited)
        assert.instanceOf(defectOf(yield* Effect.exit(kernel.invoke(textSlugify, { text: 'after' }))), StdioPluginExited)
      }),
    ),
  )

  it.live('kernel.reload hot-replaces the process make-before-break: in-flight calls finish on the old one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const connections: Array<StdioConnection> = []
        const onConnected = (connection: StdioConnection) => connections.push(connection)
        const kernel = yield* makeKernel([notesPlugin, pyTextPlugin({ onConnected })])
        const inflight = yield* Effect.forkChild(kernel.invoke(textSlugify, { text: 'slow v1' }))
        yield* Effect.sleep(50)
        const info = yield* kernel.reload([notesPlugin, pyTextPlugin({ version: '2.0.0', script: scriptWithSuffix('-v2'), onConnected })])
        assert.strictEqual(info.id, 2)
        const [oldProcess, newProcess] = connections
        assert.notStrictEqual(oldProcess?.pid, newProcess?.pid)
        assert.isTrue(isAlive(oldProcess?.pid ?? -1), 'old process still serves the in-flight call')
        assert.deepStrictEqual(yield* kernel.invoke(textSlugify, { text: 'new call' }), { slug: 'new-call-v2' })
        assert.deepStrictEqual(yield* Fiber.join(inflight), { slug: 'slow-v1' })
        assert.isFalse(isAlive(oldProcess?.pid ?? -1), 'old process exits once its generation drained')
        assert.isTrue(isAlive(newProcess?.pid ?? -1))
      }),
    ),
  )

  it.live('a plugin that fails its handshake is excluded with a diagnostic and native behavior keeps serving', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([notesPlugin, pyTextPlugin()])
        const broken = scriptWithSuffix('')
        writeFileSync(broken, 'import sys\nsys.exit(3)\n')
        const info = yield* kernel.reload([notesPlugin, pyTextPlugin({ version: '2.0.0', script: broken })])
        assert.match(info.diagnostics.join('\n'), /py-text failed to set up/)
        assert.deepStrictEqual(yield* kernel.invoke(textSlugify, { text: 'Back To Native' }), { slug: 'back-to-native' })
      }),
    ),
  )
})
