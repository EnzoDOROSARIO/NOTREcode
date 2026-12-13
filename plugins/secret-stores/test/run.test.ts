import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { run } from '../src/run.ts'

/** A backend binary a test writes: the `/bin/sh` a store or a vault spawns, answering what the test needs. */
const fakeBackend = (body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-backend-' })
    const binary = path.join(directory, 'fixture-store')
    yield* fs.writeFileString(binary, `#!/bin/sh\n${body}\n`)
    yield* fs.chmod(binary, 0o755)

    return binary
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 20_000)

/** The one command every store and vault failure names, so the test reads the hint the caller passed through. */
const next = 'Install the store: `notre secrets backends` names the one command.'

describe('the secret backend runner', () => {
  live('bounds a chatty backend on bytes and names what it dropped', () =>
    Effect.gen(function* () {
      const binary = yield* fakeBackend(`awk 'BEGIN { for (i = 0; i < 70000; i++) printf "a"; printf "the last line\\n" }'`)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const answer = yield* run(spawner, binary, { backend: 'fixture-store', args: [], next })
      assert.strictEqual(answer.exitCode, 0)
      assert.isTrue(answer.stdout.length < 70_000, `${answer.stdout.length} characters of a 70 014-byte answer`)
      assert.isTrue(answer.stdout.startsWith('… ('), `the answer opens with what was dropped: ${answer.stdout.slice(0, 24)}`)
      assert.include(answer.stdout, 'bytes dropped)')
      assert.isTrue(answer.stdout.endsWith('the last line\n'), 'the end of an answer is the part worth keeping')
    }),
  )

  live('hands the backend its environment and answers a non-zero exit instead of failing', () =>
    Effect.gen(function* () {
      const binary = yield* fakeBackend(`printf '%s\\n' "$FIXTURE_SESSION"\nprintf 'no such item\\n' >&2\nexit 3`)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const answer = yield* run(spawner, binary, { backend: 'fixture-store', args: [], env: { FIXTURE_SESSION: 'tok' }, next })
      assert.strictEqual(answer.exitCode, 3)
      assert.strictEqual(answer.stdout, 'tok\n')
      assert.strictEqual(answer.stderr, 'no such item\n')
    }),
  )

  live('names the backend and the one command that fixes it when the binary cannot start', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const failure = yield* run(spawner, path.join(path.sep, 'nonexistent', 'fixture-store'), { backend: 'fixture-store', args: [], next }).pipe(Effect.flip)
      assert.include(failure.message, 'could not start')
      assert.strictEqual(failure.backend, 'fixture-store')
      assert.strictEqual(failure.hint, next)
    }),
  )
})
