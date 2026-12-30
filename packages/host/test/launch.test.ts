import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Path } from 'effect'
import { launch } from '../src/launch.ts'

/**
 * `@notrecode/host/launch`: one program started without a shell, its arguments passed through as an array, and the three
 * outcomes worded the same way for every caller — started, exited with a failure, never ran. Every program here is a
 * stub file on a scratch folder, so no window opens and nothing on this machine is touched.
 */

/** A stub program that records its argv and exits with `code`. */
const stub = (code: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'launch-' })
    const argv = path.join(root, 'argv.txt')
    const program = path.join(root, 'stub')
    yield* fs.writeFileString(program, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argv}"\nexit ${code}\n`)
    yield* fs.chmod(program, 0o755)

    return { argv, program }
  })

const argvOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file)

    return text.split('\n').filter(line => line !== '')
  })

describe('launch', () => {
  it.effect('passes the arguments as an array, one per entry, and a zero exit is done', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const { argv, program } = yield* stub(0)
      // A folder with a space and a quote in it: one argument, never a shell line that splits or drops it.
      const folder = '/tmp/a folder with "quotes"'
      const bundle = '/Applications/Ghostty.app'
      yield* launch({ spawner, program, args: ['-a', bundle, folder], timeoutMillis: 3_000 })
      assert.deepStrictEqual(yield* argvOf(argv), ['-a', bundle, folder])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('names the program and its exit code when it runs and fails', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const { program } = yield* stub(3)
      const failure = yield* launch({ spawner, program, args: [], timeoutMillis: 3_000 }).pipe(Effect.flip)
      assert.strictEqual(failure.reason, 'exit')
      assert.strictEqual(failure.program, program)
      assert.strictEqual(failure.detail, '3')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('names the program that never ran, with its own message', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const failure = yield* launch({ spawner, program: '/nonexistent/terminal-app', args: [], timeoutMillis: 3_000 }).pipe(Effect.flip)
      assert.strictEqual(failure.reason, 'start')
      assert.strictEqual(failure.program, '/nonexistent/terminal-app')
      assert.include(failure.detail, 'terminal-app')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
