import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { toolOperations } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { codeRun } from '../src/contracts.ts'
import { declarationsFor } from '../src/declarations.ts'
import { ledgerBump, mathAdd, notesGet } from './harness.ts'

/** tsrs starts a native compiler per check: well under a second locally, slower on a loaded worker. */
const compilerTimeout = 30_000

const goodProgram = `
const files = await api.fs.glob({ pattern: '**/*.ts' })
const reads = await Promise.all(files.paths.map(path => api.fs.read({ path })))
const largest = reads.reduce((best, file) => (file.totalLines > best.totalLines ? file : best))
const sum: number = (await api.math.add({ a: 1, b: 2 })).sum
const shell = await api.shell.run({ command: 'ls' })
const code = shell._tag === 'Completed' ? shell.exitCode : null
try { await api.notes.get({ name: 'x' }) } catch (error) { if (error instanceof OperationError) console.log(error.tag) }
await api.ledger.bump({})
return { largest: largest.path, sum, code }
`

const badProgram = `
const file = await api.fs.read({ file: 'README.md' })
return file.content
`

/** Type-checks a program against the generated API exactly as a model would write it: the body of an async function. */
const typecheck = (declarations: string, program: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-codemode-dts-' })
      yield* fs.writeFileString(path.join(directory, 'api.d.ts'), declarations)
      yield* fs.writeFileString(path.join(directory, 'program.ts'), `async function program(): Promise<unknown> {\n${program}\n}\n`)
      yield* fs.writeFileString(
        path.join(directory, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true, target: 'es2023', lib: ['es2023'], types: [], exactOptionalPropertyTypes: true },
          files: ['api.d.ts', 'program.ts'],
        }),
      )
      const root = yield* path.fromFileUrl(new URL('../../..', import.meta.url))
      const handle = yield* spawner.spawn(
        ChildProcess.make(path.join(root, 'node_modules/.bin/tsrs'), ['--noEmit', '-p', path.join(directory, 'tsconfig.json')]),
      )
      const [exitCode, output] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.all))], { concurrency: 'unbounded' })

      return { exitCode: Number(exitCode), output }
    }),
  )

describe('generated declarations', () => {
  it.live(
    'compile with tsrs, and a program that misuses an operation fails to compile',
    () =>
      Effect.gen(function* () {
        const generated = declarationsFor([...toolOperations, mathAdd, notesGet, ledgerBump, codeRun])
        const good = yield* typecheck(generated.text, goodProgram)
        assert.strictEqual(good.exitCode, 0, good.output)
        const bad = yield* typecheck(generated.text, badProgram)
        assert.notStrictEqual(bad.exitCode, 0)
        assert.include(bad.output, "'file' does not exist in type 'ReadInput'")
      }).pipe(Effect.provide(NodeServices.layer)),
    compilerTimeout,
  )
})
