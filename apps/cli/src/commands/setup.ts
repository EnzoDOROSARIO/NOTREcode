import { type OnboardingStepStatus, onboardingSkip } from '@notrecode/plugin-manager/contracts'
import { runSteps, type StepCalls, SetupWalk } from '@notrecode/plugin-manager/cli/setup-walk'
import { Effect, Stdio } from 'effect'
import { callerOf } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { CliSettings } from '../settings.ts'

/**
 * `notre setup`: the CLI's routing of the guided onboarding — what to boot, which `--skip`/`--unskip` writes to make, and
 * which of a terminal, a pipe or `--yes` answers. The walk itself, its prompts, its prose and its last line are the
 * plugin manager's (`@notrecode/plugin-manager/cli/setup-walk`), so `notre setup` and `notre plugins add` walk one engine.
 */

const keyOf = (step: { readonly plugin: string; readonly id: string }) => `${step.plugin}/${step.id}`

/**
 * `--yes`: every pending step whose `unattended` is `run` runs with its defaults; the others are left and listed, and so
 * is a step with a prompt nothing answers (no default, no choice: a model to pick before any account offers one).
 */
const unattendedDecision = (step: OnboardingStepStatus) => {
  if (step.unattended === 'leave') return SetupWalk.settle(step, 'left', `${keyOf(step)}: left for you (${step.command ?? step.hint})`)
  if (step.action === null) return SetupWalk.settle(step, 'left', `${keyOf(step)}: no action — ${step.hint}`)
  if (step.action.prompts.some(prompt => prompt.default === null && prompt.choices.length === 0))
    return SetupWalk.settle(step, 'left', `${keyOf(step)}: nothing to choose yet — ${step.hint}`)
  return SetupWalk.answer(SetupWalk.defaultsOf(step))
}

const runUnattended = (calls: StepCalls) => SetupWalk.walk({ calls, plugin: undefined, decide: step => Effect.succeed(unattendedDecision(step)) })

export interface SetupOptions {
  readonly yes: boolean
  readonly skip: ReadonlyArray<string>
  readonly unskip: ReadonlyArray<string>
}

const splitKey = (key: string) => {
  const at = key.indexOf('/')
  return at <= 0 ? undefined : { plugin: key.slice(0, at), id: key.slice(at + 1) }
}

/**
 * `notre setup`: on a terminal, the interactive wizard; `--yes`, the unattended run (with `--json`, the outcomes and the
 * final status as data); otherwise (a pipe) the one step that blocks and its action, so a reader gets the next thing to
 * do instead of a wall; `--json` alone prints the steps as data, so a script or another agent sees exactly what is
 * missing and which operation fixes each step. `--skip`/`--unskip` record the user's choice first. An installation that
 * is still incomplete exits non-zero, in every mode: `--json` writes its report to stdout first.
 */
export const setup = (options: SetupOptions = { yes: false, skip: [], unskip: [] }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const settings = yield* CliSettings
        const stdio = yield* Stdio.Stdio
        const calls = callerOf(kernel)
        for (const [keys, skipped] of [
          [options.skip, true],
          [options.unskip, false],
        ] as const)
          for (const key of keys) {
            const step = splitKey(key)
            if (step === undefined)
              return yield* Effect.fail(
                cliErrors.failure(`${key} is not a step`, 'Name a step as <plugin>/<id>; `notre setup --json` lists them.', 'invalid_value'),
              )
            yield* kernel.invoke(onboardingSkip, { ...step, skipped }).pipe(Effect.mapError(cliErrors.renderError))
          }
        if (options.yes) {
          const walked = yield* runUnattended(calls)
          yield* render(
            { outcomes: walked.outcomes, report: walked.report },
            Effect.andThen(SetupWalk.listSteps(walked.report), SetupWalk.summarize(walked.report, 'pipe')),
          )
          yield* SetupWalk.incomplete(walked.report, 'pipe')
          return walked.report
        }
        const interactive = !settings.json && (yield* stdio.stdinIsTerminal)
        if (interactive) {
          const report = yield* runSteps({ calls })
          yield* SetupWalk.incomplete(report, 'terminal')
          return report
        }
        const report = yield* SetupWalk.status(calls)
        yield* render(report, SetupWalk.nextStep(report))
        yield* SetupWalk.incomplete(report, 'pipe')

        return report
      }),
    { pluginLoad: 'once', capabilities: ['sessions', 'ai-accounts'] },
  )
