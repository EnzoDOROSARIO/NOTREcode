import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import {
  Caller,
  type CallerShape,
  CliFailure,
  type CliCommand,
  Confirm,
  failure,
  Output,
  type OutputShape,
  Server,
  type ServerShape,
} from '@notrecode/cli-plugin'
import { Scrub } from '@notrecode/replay'
import { Effect, Exit, FileSystem, Path, Ref, Stream } from 'effect'
import { replayPlayCommand } from '../src/cli/replay.ts'
import { tuiReplayOperations, tuiReplayProjectors } from '../src/tui/scene.ts'

const never = failure('the player calls no kernel', 'None.')
const noCaller: CallerShape = {
  remote: false,
  invoke: () => Effect.fail(never),
  invokeTyped: () => Effect.fail(never),
  invokeEncoded: () => Effect.fail(never),
  stream: () => Stream.fail(never),
  streamEncoded: () => Stream.fail(never),
}
const noServer: ServerShape = { invoke: () => Effect.fail(never) }

/** `notre replay play` as the CLI runs it after a `boot: 'none'` prepare, with stdout and stderr collected in order. */
const play = (options: { readonly command: CliCommand; readonly file: string }) =>
  Effect.gen(function* () {
    const lines = yield* Ref.make<ReadonlyArray<string>>([])
    const push = (text: string) => Ref.update(lines, current => [...current, text])
    const out: OutputShape = { write: push, line: (text = '') => push(text), status: (text = '') => push(`! ${text}`), diagnostic: push }
    const exit = yield* options.command.run({ args: { file: options.file }, flags: {}, usage: 'notre replay play', prepared: undefined }).pipe(
      Effect.provideService(Caller, noCaller),
      Effect.provideService(Output, out),
      Effect.provideService(Confirm, () => Effect.fail(never)),
      Effect.provideService(Server, noServer),
      Effect.scoped,
      Effect.exit,
    )

    return { exit, lines: yield* Ref.get(lines) }
  })

const failureOf = <E>(exit: Exit.Exit<void, E>): CliFailure => {
  if (Exit.isSuccess(exit)) return assert.fail('expected a failure')
  const reason = exit.cause.reasons.find(found => found._tag === 'Fail')
  const error = reason?._tag === 'Fail' ? reason.error : undefined
  return error instanceof CliFailure ? error : assert.fail('expected a CliFailure')
}

describe('notre replay play', () => {
  it.effect('a path that is not there is a missing target that names how to get a recording', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const result = yield* play({ command: replayPlayCommand, file: path.join(dir, 'documents.notrereplay') })
      const refused = failureOf(result.exit)

      assert.strictEqual(refused.code, 'not_found')
      assert.match(refused.message, /documents\.notrereplay does not exist$/u)
      assert.match(refused.hint, /`notre replay record`/u)
      assert.deepStrictEqual(result.lines, [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a process with no terminal UI refuses to play instead of reaching for one', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const file = path.join(dir, 'session.notrereplay')
      yield* fs.writeFileString(file, 'not a .notrereplay\n')
      const result = yield* play({ command: replayPlayCommand, file })
      const refused = failureOf(result.exit)

      assert.match(refused.message, /no terminal UI/u)
      assert.match(refused.hint, /notre replay record/u)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('the TUI scene', () => {
  it('registers one projector per operation, and decodes each operation through one contract', () => {
    const registry = Scrub.projectors(tuiReplayProjectors)
    const ids = tuiReplayOperations.map(operation => operation.id)

    assert.strictEqual(Scrub.declared(registry).length, tuiReplayProjectors.flatMap(projector => projector.operations).length)
    assert.strictEqual(new Set(ids).size, ids.length)
  })
})
