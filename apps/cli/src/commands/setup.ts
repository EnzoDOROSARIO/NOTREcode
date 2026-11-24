import type { KernelShape } from '@maocode/kernel'
import { Onboarding, onboardingStatus, type OnboardingStepStatus } from '@maocode/plugin-manager'
import { Effect, Stdio } from 'effect'
import { Prompt } from 'effect/cli'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { CliSettings } from '../settings.ts'

const mark = (step: OnboardingStepStatus) => (step.status === 'done' ? '✓' : step.status === 'unavailable' ? '–' : '◻')

const ask = <A>(prompt: Prompt.Prompt<A>) =>
  Prompt.run(prompt).pipe(
    Effect.catchTag('QuitError', () => Effect.fail(cliErrors.failure('setup stopped', 'Run `mao setup` again to continue where you left off.', 'cancelled'))),
  )

/** Answers a step's prompts, then calls its action operation through the kernel, like any other channel would. */
const runAction = (kernel: KernelShape, step: OnboardingStepStatus) =>
  Effect.gen(function* () {
    const out = yield* Output
    const action = step.action
    if (action === null) return false
    const answers: Record<string, string> = {}
    for (const prompt of action.prompts)
      answers[prompt.key] =
        prompt.choices.length > 0
          ? yield* ask(Prompt.Select({ message: prompt.label, choices: prompt.choices.map(choice => ({ title: choice, value: choice })) }))
          : yield* ask(Prompt.String({ message: prompt.label, ...(prompt.default === null ? {} : { default: prompt.default }) }))
    const result = yield* Effect.result(kernel.invokeEncoded(action.operation, Onboarding.fillTemplate(action.input, answers)))
    if (result._tag === 'Success') {
      yield* out.line(`  ✓ ${action.label}`)
      return true
    }
    const failure = cliErrors.renderError(result.failure)
    yield* out.line(`  ✕ ${failure.message}`)
    yield* out.line(`    ${failure.hint}`)
    return false
  })

/**
 * The guided setup on a terminal: each step that is not done shows its hint and offers its action (asking for the
 * values it needs); then the status is checked again. Unavailable steps say which plugin to enable.
 */
export const runSteps = (options: { readonly kernel: KernelShape; readonly plugin?: string }) =>
  Effect.gen(function* () {
    const out = yield* Output
    const input = options.plugin === undefined ? {} : { plugin: options.plugin }
    const before = yield* options.kernel.invoke(onboardingStatus, input).pipe(Effect.mapError(cliErrors.renderError))
    for (const step of before.steps) {
      yield* out.line(`${mark(step)} ${step.title}${step.optional ? ' (optional)' : ''}`)
      if (step.status === 'done') continue
      yield* out.line(`  ${step.hint}`)
      if (step.command !== null) yield* out.line(`  or: ${step.command}`)
      if (step.status === 'unavailable' || step.action === null) continue
      const go = yield* ask(Prompt.Confirm({ message: `${step.action.label}?`, initial: !step.optional }))
      if (go) yield* runAction(options.kernel, step)
    }
    const after = yield* options.kernel.invoke(onboardingStatus, input).pipe(Effect.mapError(cliErrors.renderError))
    const left = after.steps.filter(step => step.status !== 'done' && !step.optional)
    yield* out.line(left.length === 0 ? 'setup complete' : `${left.length} step${left.length === 1 ? '' : 's'} left: run \`mao setup\` again when ready`)
    return after
  })

/**
 * `mao setup`: on a terminal, the interactive wizard; otherwise (a pipe, `--json`) the steps as data, so a script or
 * another agent sees exactly what is missing and which operation fixes each step.
 */
export const setup = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const settings = yield* CliSettings
        const stdio = yield* Stdio.Stdio
        const interactive = !settings.json && (yield* stdio.stdinIsTerminal)
        if (interactive) return yield* runSteps({ kernel })
        const report = yield* kernel.invoke(onboardingStatus, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          report,
          Effect.gen(function* () {
            for (const step of report.steps) {
              yield* out.line(`${mark(step)} ${step.plugin}/${step.id}\t${step.title}${step.optional ? ' (optional)' : ''}`)
              if (step.status === 'done') continue
              yield* out.line(`    ${step.hint}`)
              if (step.command !== null) yield* out.line(`    ${step.command}`)
              if (step.action !== null) yield* out.line(`    operation: ${step.action.operation} ${JSON.stringify(step.action.input)}`)
            }
            yield* out.line(report.complete ? 'setup complete' : 'setup incomplete: run `mao setup` on a terminal for the guided version')
          }),
        )
        return report
      }),
    { pluginLoad: 'once' },
  )
