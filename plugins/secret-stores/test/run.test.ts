import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Formatter, Path, type Scope, Tracer } from 'effect'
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

/** An answer of 5 MB, past the 4 MiB a backend's output is read to, with a word at each end that no failure may show. */
const tooLong = `printf 'planted-start'\nhead -c 5000000 /dev/zero | tr '\\0' 'a'\nprintf 'planted-end\\n'`

/** The one command every store and vault failure names, so the test reads the hint the caller passed through. */
const next = 'Install the store: `notre secrets backends` names the one command.'

describe('the secret backend runner', () => {
  live('refuses an answer longer than it reads, and shows none of it in the failure or the trace', () =>
    Effect.gen(function* () {
      const binary = yield* fakeBackend(tooLong)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const spans: Array<Tracer.NativeSpan> = []
      const recording = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          spans.push(span)
          return span
        },
      })
      const failure = yield* run(spawner, binary, {
        backend: 'fixture-store',
        args: [],
        next,
        whenCut: { subject: 'the value of FIXTURE_KEY', next: 'Store a shorter value.' },
      }).pipe(Effect.flip, Effect.provideService(Tracer.Tracer, recording))
      assert.include(failure.message, 'more than the 4 MiB read for the value of FIXTURE_KEY')
      assert.strictEqual(failure.hint, 'Store a shorter value.')

      assert.isNotEmpty(spans, 'the run leaves a span')
      const shown = [
        failure.message,
        failure.hint,
        String(failure),
        ...spans.map(span => `${span.name} ${Formatter.format([...span.attributes])} ${Formatter.format(span.events)} ${Formatter.format(span.status)}`),
      ].join('\n')
      for (const part of ['planted-start', 'planted-end', 'aaaa', 'bytes dropped']) assert.notInclude(shown, part)
    }),
  )

  live('refuses a long answer when the caller said nothing, and gives its end only to who asks for the tail', () =>
    Effect.gen(function* () {
      const binary = yield* fakeBackend(tooLong)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const failure = yield* run(spawner, binary, { backend: 'fixture-store', args: [], next }).pipe(Effect.flip)
      assert.strictEqual(failure.hint, next)

      const answer = yield* run(spawner, binary, { backend: 'fixture-store', args: [], next, whenCut: 'tail' })
      assert.isTrue(answer.stdout.startsWith('… ('), `the answer opens with what was dropped: ${answer.stdout.slice(0, 24)}`)
      assert.isTrue(answer.stdout.endsWith('planted-end\n'))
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
