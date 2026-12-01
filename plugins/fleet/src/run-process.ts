import { Host } from '@maocode/host'
import { Duration, Effect, Option, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { TestResult } from './contracts.ts'

/** Keeps the tail of a stream: a test summary and an error message come last. */
const makeTail = (limit: number) => {
  let text = ''
  return {
    push: (chunk: string) => {
      text += chunk
      if (text.length > limit * 2) text = text.slice(-limit)
    },
    snapshot: () => (text.length > limit ? text.slice(-limit) : text),
  }
}

export interface ProcessOutcome {
  readonly status: 'exited' | 'timedOut'
  /** Null when the process died from a signal rather than exiting (a timeout kills its process group). */
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
}

const testOutputLimit = 2_000

/** A command's output is capped the same way a test file's is: the tail is what explains a failure. */
export const commandOutputLimit = 10_000

/**
 * Runs one process and collects the tail of its stdout and stderr. A timeout interrupts the collection, then closes the
 * scope, which kills the process group (Effect spawns children as group leaders and `forceKillAfter` escalates).
 */
export const runProcess = Effect.fn('fleet run-process')(function* (input: {
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly directory: string
  readonly shell?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly outputLimit: number
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const stdout = makeTail(input.outputLimit)
  const stderr = makeTail(input.outputLimit)
  const drain = (stream: Stream.Stream<Uint8Array, unknown>, sink: ReturnType<typeof makeTail>) =>
    Stream.runForEach(Stream.decodeText(stream), chunk => Effect.sync(() => sink.push(chunk))).pipe(Effect.ignore)
  const startedAt = performance.now()

  const outcome = yield* Effect.scoped(
    Effect.gen(function* () {
      const spawned = yield* Effect.result(
        spawner.spawn(
          ChildProcess.make(input.command, input.args ?? [], {
            cwd: input.directory,
            stdin: 'ignore',
            shell: input.shell ?? false,
            forceKillAfter: '1 second',
          }),
        ),
      )
      if (spawned._tag === 'Failure') return { status: 'exited' as const, exitCode: 127, spawnMessage: spawned.failure.message }
      const handle = spawned.success
      const finished = Effect.all([Effect.result(handle.exitCode), drain(handle.stdout, stdout), drain(handle.stderr, stderr)], {
        concurrency: 'unbounded',
      })
      const completed = input.timeoutMs === undefined ? Option.some(yield* finished) : yield* Effect.timeoutOption(finished, Duration.millis(input.timeoutMs))
      return Option.match(completed, {
        onNone: () => ({ status: 'timedOut' as const, exitCode: null, spawnMessage: undefined }),
        onSome: ([exit]) => ({ status: 'exited' as const, exitCode: exit._tag === 'Success' ? Number(exit.success) : null, spawnMessage: undefined }),
      })
    }),
  )
  if (outcome.spawnMessage !== undefined) stderr.push(outcome.spawnMessage)
  return {
    status: outcome.status,
    exitCode: outcome.exitCode,
    stdout: stdout.snapshot(),
    stderr: stderr.snapshot(),
    durationMs: performance.now() - startedAt,
  } satisfies ProcessOutcome
})

/**
 * Runs one test file inside `directory`, as `node <file>` by default; the worker and the local placement share this.
 * `command` is the installation's argv template for that file: every element has `{file}` replaced by `path`, the first
 * is the program and the rest its arguments, with no shell in between.
 */
export const runTestFile = (input: {
  readonly directory: string
  readonly path: string
  readonly ranOn: string
  readonly timeoutMs?: number | undefined
  /** This process's executable by default, which is the same Node the caller runs. */
  readonly execPath?: string | undefined
  /** `["pnpm", "exec", "vitest", "run", "{file}"]`: the program, then its arguments. Unset runs `node <file>`. */
  readonly command?: ReadonlyArray<string> | undefined
}) =>
  Effect.gen(function* () {
    const host = yield* Host
    const expanded = input.command?.map(part => part.replaceAll('{file}', input.path))
    const outcome = yield* runProcess({
      command: expanded?.[0] ?? input.execPath ?? host.execPath,
      args: expanded === undefined ? [input.path] : expanded.slice(1),
      directory: input.directory,
      timeoutMs: input.timeoutMs,
      outputLimit: testOutputLimit,
    })
    const result: TestResult = {
      path: input.path,
      exitCode: outcome.exitCode ?? 1,
      output: `${outcome.stdout}\n${outcome.stderr}`.trim().slice(0, testOutputLimit),
      durationMs: outcome.durationMs,
      ranOn: input.ranOn,
    }
    return result
  })
