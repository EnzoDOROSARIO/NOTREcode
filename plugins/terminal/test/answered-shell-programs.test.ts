import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ParsedCommand } from '@notrecode/host'
import { Effect, type Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { psRowOf } from '../src/foreground.ts'
import { makeShellReader } from '../src/shell-reader.ts'
import { answeredShellPrograms } from './answered-shell-programs.ts'

/**
 * The contract of `answered-shell-programs.ts`: every case runs against the real `ps` and `sh` and against the answers from
 * memory, with the same assertions, so the two cannot drift apart.
 */

interface World {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
}

const memoryAnswers = (asked: { readonly program: string; readonly args: ReadonlyArray<string> }) => {
  if (asked.program === 'ps' && asked.args.includes('-p')) return { stdout: '    1     1    -1 ?? init\n' }
  if (asked.program === 'sh' && asked.args[0] === '-c' && asked.args[1]?.includes('printf "hi %s"') === true) return { stdout: 'hi 42' }
  if (asked.program === 'sh' && asked.args[0] === '-c') return { stdout: '    1     1    -1 ?? init\n' }
  return undefined
}

const worlds: ReadonlyArray<{
  readonly name: string
  readonly make: () => Effect.Effect<World, unknown, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner>
}> = [
  {
    name: 'the real programs',
    make: () => Effect.map(ChildProcessSpawner.ChildProcessSpawner, spawner => ({ spawner })),
  },
  {
    name: 'the answers from memory',
    make: () => Effect.succeed({ spawner: answeredShellPrograms(memoryAnswers).spawner }),
  },
]

const live = (body: Effect.Effect<void, unknown, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner>) =>
  body.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe.each(worlds)('ps and sh: $name', ({ make }) => {
  it.live('read the row of a shell, answered in the shape both `ps` print', () =>
    live(
      Effect.gen(function* () {
        const { spawner } = yield* make()
        const row = yield* spawner.string(ParsedCommand.make('ps', ['-o', 'pid=,pgid=,tpgid=,tty=,comm=', '-p', '1']))
        const parsed = psRowOf(row.trim())
        assert.strictEqual(parsed?.pid, 1)
        assert.isAbove(parsed?.command.length ?? 0, 0)
        assert.isAbove(parsed?.tty.length ?? 0, 0)
      }),
    ),
  )

  it.live('run a `sh -c` script and print its stdout', () =>
    live(
      Effect.gen(function* () {
        const { spawner } = yield* make()
        const printed = yield* spawner.string(ParsedCommand.make('sh', ['-c', 'printf "hi %s" "$1"', 'sh', '42']))
        assert.strictEqual(printed, 'hi 42')
      }),
    ),
  )

  it.live('treat a shell with no terminal as not at its prompt', () =>
    live(
      Effect.gen(function* () {
        const { spawner } = yield* make()
        const reader = yield* makeShellReader.pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
        assert.isFalse(yield* reader.atPrompt(1, { fresh: true }))
      }),
    ),
  )
})
