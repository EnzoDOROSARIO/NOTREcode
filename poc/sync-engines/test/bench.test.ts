import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Console, Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** Runs a script of this trial the way a person does and hands back the JSON lines it printed. */
const lines = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('node', [...args], { stdin: 'ignore' }))
    const [out, error, code] = yield* Effect.all(
      [
        handle.stdout.pipe(
          Stream.decodeText,
          Stream.splitLines,
          Stream.tap(line => Console.log(line)),
          Stream.runCollect,
        ),
        Stream.mkString(Stream.decodeText(handle.stderr)),
        handle.exitCode,
      ],
      { concurrency: 'unbounded' },
    )
    assert.strictEqual(Number(code), 0, error.slice(-4000))

    return out
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the sync engine trial', () => {
  // Both scripts are whole programs: Effect, SQLite and a server start in the first, a bundler in the second.
  it.live(
    'runs every engine through its cases',
    () =>
      Effect.gen(function* () {
        const printed = yield* lines(['poc/sync-engines/bench.ts', '2000', '5'])
        for (const engine of ['ours', 'syncular', 'tanstack-db'])
          assert.isTrue(
            printed.some(line => line.includes(`"engine":"${engine}"`)),
            engine,
          )
      }),
    120_000,
  )

  it.live(
    'weighs what each client adds to a page',
    () => Effect.map(lines(['poc/sync-engines/bench/size.ts']), printed => assert.strictEqual(printed.length, 6)),
    120_000,
  )
})
