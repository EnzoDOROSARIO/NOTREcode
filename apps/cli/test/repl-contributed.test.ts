import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Queue, Ref, Stdio, Stream, Terminal } from 'effect'
import { cliErrors } from '../src/errors.ts'
import { bufferedOutput } from '../src/output.ts'
import { replLoop } from '../src/repl-loop.ts'
import type { ReplCalls } from '../src/turn.ts'
import { scratch } from './harness.ts'

/**
 * A plugin adds a REPL slash command the way it adds one to the web composer: a `ComposerCommand` whose `run` is one
 * operation (ownership-round-2 S3). A name the REPL does not own itself is looked up in `ui.contributions` before it is
 * read as a table command, and runs that operation with its declared input through the command the CLI generates for it.
 */

const tidy = {
  _tag: 'ComposerCommand',
  plugin: 'fixture',
  id: 'fixture.tidy',
  slash: 'tidy',
  title: 'Tidy',
  section: 'commands',
  run: { _tag: 'Operation', operation: 'fixture.tidy', input: { deep: true } },
}

const onThread = { ...tidy, id: 'fixture.sweep', slash: 'sweep', run: { _tag: 'Operation', operation: 'fixture.sweep', input: { threadId: '{threadId}' } } }

/** A line-mode terminal fed from a list: `readLine` returns each line, then fails like a closed stdin. */
const scriptedTerminal = (lines: ReadonlyArray<string>) =>
  Layer.effect(
    Terminal.Terminal,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<string, Terminal.QuitError>()
      for (const line of lines) yield* Queue.offer(queue, line)
      yield* Queue.fail(queue, new Terminal.QuitError({}))
      return Terminal.make({
        columns: Effect.succeed(80),
        rows: Effect.succeed(24),
        size: Effect.die('not a terminal'),
        readInput: Effect.die('not a terminal'),
        readLine: Queue.take(queue),
        display: () => Effect.void,
      })
    }),
  )

/** Answers `ui.contributions` with the fixture commands and refuses every other call, so nothing pretends to be a kernel. */
const calls: ReplCalls = {
  invoke: operation => Effect.fail(cliErrors.failure(`no ${operation.id} here`, 'This test answers ui.contributions only.', 'operation_failed')),
  stream: operation => Stream.fail(cliErrors.failure(`no ${operation.id} here`, 'This test answers ui.contributions only.', 'operation_failed')),
  invokeEncoded: operationId =>
    operationId === 'ui.contributions'
      ? Effect.succeed([tidy, onThread])
      : Effect.fail(cliErrors.failure(`no ${operationId} here`, 'This test answers ui.contributions only.', 'operation_failed')),
  streamEncoded: operationId => Stream.fail(cliErrors.failure(`no ${operationId} here`, 'This test answers ui.contributions only.', 'operation_failed')),
}

describe('REPL slash commands plugins contribute', () => {
  it.live(
    'runs a contributed command’s operation with its input, and says a thread command needs a thread',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const ran = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([])
        const output = yield* bufferedOutput
        const lines = ['/tidy', '/sweep', '/exit']
        yield* replLoop({
          calls,
          home: dirs.home,
          project: dirs.project,
          options: { agent: undefined, model: undefined, thread: undefined, continueLast: false, resumePick: false, initialPrompt: undefined },
          slashFallback: words => Ref.update(ran, all => [...all, words]),
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(`${lines.join('\n')}\n`)), stdinIsTerminal: Effect.succeed(false) }),
              scriptedTerminal(lines),
              output.layer,
            ),
          ),
        )
        assert.deepStrictEqual(yield* Ref.get(ran), [['ops', 'run', 'fixture.tidy', '{"deep":true}']])
        assert.include(yield* output.text, '/sweep acts on a thread')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    20_000,
  )
})
