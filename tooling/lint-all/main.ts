import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Array, Clock, Console, Effect, Runtime, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `node --run lint`: every lint step runs to its end and one summary names each red step.
 *
 * The script was an `&&` chain, so a red oxlint hid a red knip cap, a cycle and a stale plan index behind it: on
 * 2026-12-13 one landing line was refused four times in a row at `lint`, each time for the next step of the chain. The
 * steps are independent, so they run side by side (at most three at a time: oxlint and knip each use several cores) and
 * their output is printed whole, in step order, as the chain printed it.
 */

const steps: ReadonlyArray<LintStep> = [
  // Every rule is error or off (rule-severity.test.ts), so a finding of any kind fails; --deny-warnings is the backstop.
  { name: 'oxlint', command: ['node_modules/.bin/oxlint', '--deny-warnings'] },
  { name: 'cycles', command: ['node', '--run', 'lint:cycles'] },
  { name: 'unused', command: ['node', '--run', 'lint:unused'] },
  { name: 'boundaries', command: ['node', '--run', 'lint:boundaries'] },
  { name: 'toolchain-pin', command: ['node', 'tooling/toolchain-pin/main.ts'] },
  { name: 'plans', command: ['node', '--run', 'plans:check'] },
]

export interface LintStep {
  readonly name: string
  readonly command: ReadonlyArray<string>
}

export interface StepOutcome {
  readonly name: string
  readonly code: number
  readonly millis: number
  readonly stdout: string
  readonly stderr: string
}

const runStep = (step: LintStep) =>
  Effect.scoped(
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const [command = 'node', ...args] = step.command
      const handle = yield* spawner.spawn(ChildProcess.make(command, args))
      const [code, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )

      return { name: step.name, code: Number(code), millis: (yield* Clock.currentTimeMillis) - started, stdout, stderr } satisfies StepOutcome
    }),
  )

/** Every step to its end, `concurrency` at a time, outcomes in step order. The preflight runs its steps through it too. */
const runAll = (input: { readonly steps: ReadonlyArray<LintStep>; readonly concurrency: number }) =>
  Effect.forEach(input.steps, runStep, { concurrency: input.concurrency })

/** The last line of the run: `lint: 2 of 6 steps red: oxlint, unused`, or the all-green count. */
const summaryLine = (outcomes: ReadonlyArray<StepOutcome>): string => {
  const red = outcomes.filter(outcome => outcome.code !== 0).map(outcome => outcome.name)
  return Array.isReadonlyArrayEmpty(red)
    ? `lint: all ${outcomes.length} steps green`
    : `lint: ${red.length} of ${outcomes.length} steps red: ${red.join(', ')}. Each red step's own findings are above; fix them all before landing.`
}

export const LintAll = { steps, runAll, summaryLine }

class LintStepsRed extends Schema.TaggedError<LintStepsRed>()('LintStepsRed', { message: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

const program = Effect.gen(function* () {
  const outcomes = yield* runAll({ steps, concurrency: 3 })
  for (const outcome of outcomes) {
    if (outcome.stdout.trim() !== '') yield* Console.log(outcome.stdout.trimEnd())
    if (outcome.stderr.trim() !== '') yield* Console.error(outcome.stderr.trimEnd())
  }
  const summary = summaryLine(outcomes)
  if (outcomes.every(outcome => outcome.code === 0)) return yield* Console.log(summary)
  yield* Console.error(summary)
  return yield* new LintStepsRed({ message: summary })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
