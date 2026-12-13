import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { pendingCalls, type ReplCalls } from '@notrecode/agent-loop/cli/turn'
import { type CliFailure, failure, Output } from '@notrecode/cli-plugin'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Queue, Ref, Stream, Stdio, Terminal } from 'effect'
import { type ReplGenerated, replLoop, type ReplShell } from '../src/repl-loop.ts'

/**
 * The loop runs before the boot and asks for it exactly where it must — once, right after the first prompt — so a REPL
 * left at its prompt never started a runtime; and every path that calls before that prompt (`notre "<prompt>"`, `-c`,
 * `--resume <id>`) starts the boot first, which keeps them from waiting on a runtime nothing started. The CLI's own test
 * proves the other half: its REPL module statically imports no runtime.
 */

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

/** The calls a booted runtime would answer, recorded and then refused: every path here stops at its first call. */
const recordedCalls = (log: Ref.Ref<ReadonlyArray<string>>): ReplCalls => {
  const record = (label: string) =>
    Effect.andThen(
      Ref.update(log, current => [...current, label]),
      Effect.fail(failure('the boot was not reached', 'This test stops at the first call the REPL makes.', 'operation_failed')),
    )
  return {
    invoke: operation => record(`call ${operation.id}`),
    stream: operation => Stream.fromEffect(record(`stream ${operation.id}`)),
    invokeEncoded: operationId => record(`call ${operationId}`),
    streamEncoded: operationId => Stream.fromEffect(record(`stream ${operationId}`)),
  }
}

/** A shell with no commands of its own: nothing here reaches a table or a generated command. */
const emptyShell: ReplShell<ReplGenerated, never> = {
  tableCommands: [],
  generatedCommands: Effect.succeed([]),
  generatedFor: () => Effect.succeed(undefined),
  slashFallback: () => Effect.void,
  runGenerated: () => Effect.void,
}

const silentOutput = Layer.succeed(Output, { write: () => Effect.void, line: () => Effect.void, status: () => Effect.void, diagnostic: () => Effect.void })

/** The loop's whole environment: a pipe for stdin, a scripted terminal, a silent output and the platform services. */
const environment = (lines: ReadonlyArray<string>) =>
  Layer.mergeAll(
    NodeServices.layer,
    Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(`${lines.join('\n')}\n`)), stdinIsTerminal: Effect.succeed(false) }),
    scriptedTerminal(lines),
    silentOutput,
  )

/** A loop on a fresh installation home: the REPL writes its `history` file there, never beside this test. */
const live = (name: string, test: (dirs: { readonly home: string; readonly project: string }) => Effect.Effect<void, CliFailure>) =>
  it.live(
    name,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cli-repl-' })
        const dirs = { home: path.join(root, 'home'), project: path.join(root, 'project') }
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.makeDirectory(dirs.project, { recursive: true })
        yield* test(dirs)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
  )

const noOptions = { agent: undefined, model: undefined, thread: undefined, continueLast: false, resumePick: false }

describe('the REPL prompt does not wait for the runtime', () => {
  live('a REPL left at its first prompt starts the boot only after the prompt shows', dirs =>
    Effect.gen(function* () {
      const log = yield* Ref.make<ReadonlyArray<string>>([])
      const booted = yield* Deferred.make<ReplCalls, CliFailure>()
      // The CLI passes `onPromptShown: repl.start`: the boot runs behind the first prompt, once, right after that prompt
      // is written. The log is the order a person can type at the prompt before anything is parsed.
      const start = Effect.asVoid(
        Effect.andThen(
          Ref.update(log, current => [...current, 'start']),
          Deferred.succeed(booted, recordedCalls(log)),
        ),
      )
      yield* replLoop({
        calls: pendingCalls(booted, start),
        shell: emptyShell,
        home: dirs.home,
        project: dirs.project,
        options: { ...noOptions, initialPrompt: undefined },
        onPromptShown: Ref.update(log, current => [...current, 'prompt']).pipe(Effect.andThen(start)),
      }).pipe(Effect.provide(environment(['/exit'])))
      assert.deepStrictEqual(yield* Ref.get(log), ['prompt', 'start'])
    }),
  )

  live('an initial prompt starts the boot before its first call, so a resumed session cannot wait on a boot nobody started', dirs =>
    Effect.gen(function* () {
      const log = yield* Ref.make<ReadonlyArray<string>>([])
      const booted = yield* Deferred.make<ReplCalls, CliFailure>()
      // `pendingCalls` is the one thing keeping `notre "<prompt>"`, `-c` and `--resume <id>` off a runtime that only a prompt
      // would have started.
      const start = Effect.asVoid(
        Effect.andThen(
          Ref.update(log, current => [...current, 'start']),
          Deferred.succeed(booted, recordedCalls(log)),
        ),
      )
      const outcome = yield* replLoop({
        calls: pendingCalls(booted, start),
        shell: emptyShell,
        home: dirs.home,
        project: dirs.project,
        options: { ...noOptions, initialPrompt: 'hello' },
      }).pipe(
        Effect.provide(environment(['/exit'])),
        // A boot nothing started is a loop waiting for a runtime that is not coming: bound the wait so the red is a failed
        // assertion on the log, not a hung test.
        Effect.timeoutOption('5 seconds'),
      )
      assert.isTrue(Option.isSome(outcome), 'the REPL never answered: nothing started the boot behind its prompt')
      assert.deepStrictEqual(yield* Ref.get(log), ['start', 'call threads.create'])
    }),
  )
})
