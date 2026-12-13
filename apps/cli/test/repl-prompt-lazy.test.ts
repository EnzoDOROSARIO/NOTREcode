import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Layer, Option, Queue, Ref, Stream, Stdio, Terminal } from 'effect'
import { rolldown } from 'rolldown'
import { cliErrors, type CliFailure } from '../src/errors.ts'
import { bufferedOutput } from '../src/output.ts'
import { replLoop } from '../src/repl-loop.ts'
import { pendingCalls, type ReplCalls } from '../src/turn.ts'
import { scratch, type Scratch } from './harness.ts'

/**
 * The REPL draws its prompt before `@notrecode/runtime` loads. Three facts, none of them a wall clock:
 *
 * - the static module graph of `commands/repl.ts` holds neither the runtime's barrel nor `../runtime.ts`, so `notre` can
 *   answer a keystroke while the boot is still a chunk nobody parsed;
 * - the loop runs before the boot and asks for it exactly where it must — once, right after the first prompt — so a REPL
 *   that is left at its prompt never started a runtime;
 * - and every path that calls before that prompt (`notre "<prompt>"`, `-c`, `--resume <id>`) starts the boot first, which is
 *   what keeps them from waiting on a runtime nothing started.
 */

/** The module list a real bundle of `entry` parses before it runs: its own chunk, then whatever it imports statically. */
const staticModules = (entry: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.acquireUseRelease(
    Effect.promise(() =>
      rolldown({
        input: entry,
        platform: 'node',
        logLevel: 'silent',
        // The same externals the shipped CLI build leaves out (`tooling/build-externals.ts`): native addons, not code.
        external: [/^bun:sqlite$/u, /^@number0\/iroh(?:-[a-z0-9-]+)?$/u],
      }),
    ),
    built => Effect.promise(() => built.generate({ format: 'esm', minify: true })),
    built => Effect.promise(() => built.close()),
  ).pipe(
    Effect.map(built => {
      const chunks = built.output.flatMap(file => (file.type === 'chunk' ? [file] : []))
      const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
      const loaded = new Map<string, (typeof chunks)[number]>()
      const pending = [chunks[0]?.fileName ?? '']
      while (pending.length > 0) {
        const name = pending.pop()
        if (name === undefined || loaded.has(name)) continue
        const chunk = byName.get(name)
        if (chunk === undefined) continue
        loaded.set(name, chunk)
        pending.push(...chunk.imports)
      }
      return [...loaded.values()].flatMap(chunk => Object.keys(chunk.modules))
    }),
  )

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

/**
 * The calls a booted runtime would answer, recorded and then refused: every path here stops at its first call, so the log
 * says which calls ran and in what order, and nothing pretends to be a kernel.
 */
const recordedCalls = (log: Ref.Ref<ReadonlyArray<string>>): ReplCalls => {
  const record = (label: string) =>
    Effect.andThen(
      Ref.update(log, current => [...current, label]),
      Effect.fail(cliErrors.failure('the boot was not reached', 'This test stops at the first call the REPL makes.', 'operation_failed')),
    )
  return {
    invoke: operation => record(`call ${operation.id}`),
    stream: operation => Stream.fromEffect(record(`stream ${operation.id}`)),
    invokeEncoded: operationId => record(`call ${operationId}`),
    streamEncoded: operationId => Stream.fromEffect(record(`stream ${operationId}`)),
  }
}

/** The loop's whole environment: a pipe for stdin, a scripted terminal, a buffered output and the platform services. */
const environment = (lines: ReadonlyArray<string>) =>
  Effect.map(bufferedOutput, output =>
    Layer.mergeAll(
      NodeServices.layer,
      Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(`${lines.join('\n')}\n`)), stdinIsTerminal: Effect.succeed(false) }),
      scriptedTerminal(lines),
      output.layer,
    ),
  )

/** A loop on a fresh installation home: the REPL writes its `history` file there, never beside this test. */
const live = (name: string, test: (dirs: Scratch) => Effect.Effect<void, CliFailure>, timeout: number) =>
  it.live(
    name,
    () =>
      Effect.gen(function* () {
        yield* test(yield* scratch)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    timeout,
  )

describe('the REPL prompt does not wait for the runtime', () => {
  it.effect(
    'commands/repl.ts statically imports neither @notrecode/runtime nor ../runtime.ts',
    () =>
      Effect.gen(function* () {
        const modules = yield* staticModules(`${import.meta.dirname}/../src/commands/repl.ts`)
        assert.isAbove(modules.length, 0, 'the REPL bundled no module')
        assert.deepStrictEqual(
          modules.filter(id => id.endsWith('/packages/runtime/src/index.ts')),
          [],
          'commands/repl.ts pulls the runtime barrel: import the runtime inside the boot, so the prompt is drawn before any of it is parsed',
        )
        assert.deepStrictEqual(
          modules.filter(id => id.endsWith('/apps/cli/src/runtime.ts')),
          [],
          'commands/repl.ts pulls ../runtime.ts: it is the boot’s import, not the loop’s',
        )
      }),
    60_000,
  )

  live(
    'a REPL left at its first prompt starts the boot only after the prompt shows',
    dirs =>
      Effect.gen(function* () {
        const log = yield* Ref.make<ReadonlyArray<string>>([])
        const booted = yield* Deferred.make<ReplCalls, CliFailure>()
        // `commands/repl.ts` passes `onPromptShown: repl.start`: the boot runs behind the first prompt, once, right after
        // that prompt is written. The log is the order a person can type at the prompt before anything is parsed.
        const start = Effect.asVoid(
          Effect.andThen(
            Ref.update(log, current => [...current, 'start']),
            Deferred.succeed(booted, recordedCalls(log)),
          ),
        )
        const loop = replLoop({
          calls: pendingCalls(booted, start),
          home: dirs.home,
          project: dirs.project,
          options: { agent: undefined, model: undefined, thread: undefined, continueLast: false, resumePick: false, initialPrompt: undefined },
          slashFallback: () => Effect.void,
          runGenerated: () => Effect.void,
          onPromptShown: Ref.update(log, current => [...current, 'prompt']).pipe(Effect.andThen(start)),
        })
        yield* loop.pipe(Effect.provide(yield* environment(['/exit'])))
        assert.deepStrictEqual(yield* Ref.get(log), ['prompt', 'start'])
      }),
    20_000,
  )

  live(
    'an initial prompt starts the boot before its first call, so a resumed session cannot wait on a boot nobody started',
    dirs =>
      Effect.gen(function* () {
        const log = yield* Ref.make<ReadonlyArray<string>>([])
        const booted = yield* Deferred.make<ReplCalls, CliFailure>()
        // What `commands/repl.ts` passes: the boot, started here and nowhere else. It records itself and hands its calls
        // to `pendingCalls`, which is the one thing keeping `notre "<prompt>"`, `-c` and `--resume <id>` off a runtime that
        // only a prompt would have started.
        const start = Effect.asVoid(
          Effect.andThen(
            Ref.update(log, current => [...current, 'start']),
            Deferred.succeed(booted, recordedCalls(log)),
          ),
        )
        const loop = replLoop({
          calls: pendingCalls(booted, start),
          home: dirs.home,
          project: dirs.project,
          options: { agent: undefined, model: undefined, thread: undefined, continueLast: false, resumePick: false, initialPrompt: 'hello' },
          slashFallback: () => Effect.void,
          runGenerated: () => Effect.void,
        })
        const outcome = yield* loop.pipe(
          Effect.provide(yield* environment(['/exit'])),
          // A boot nothing started is a loop waiting for a runtime that is not coming: bound the wait so the red is a
          // failed assertion on the log, not a hung test.
          Effect.timeoutOption('5 seconds'),
        )
        assert.isTrue(Option.isSome(outcome), 'the REPL never answered: nothing started the boot behind its prompt')
        assert.deepStrictEqual(yield* Ref.get(log), ['start', 'call threads.create'])
      }),
    20_000,
  )
})
