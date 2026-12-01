import { fillTemplate, onboardingSkip, onboardingStatus, type OnboardingReport, type OnboardingStepStatus } from '@maocode/plugin-manager/contracts'
import { Effect, Option, Ref, Schema, Stdio } from 'effect'
import { Prompt } from 'effect/cli'
import { callerOf } from '../caller.ts'
import { type CliFailure, cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { CliSettings } from '../settings.ts'

const marks = { done: '✓', todo: '◻', unavailable: '–', skipped: '↷' } as const
const mark = (step: OnboardingStepStatus) => marks[step.status]
const keyOf = (step: { readonly plugin: string; readonly id: string }) => `${step.plugin}/${step.id}`

/** What one step's action did: `done` (it ran and the check passes), `failed` (with the error) or `left` for the user. */
export interface StepOutcome {
  readonly step: string
  readonly outcome: 'done' | 'ran' | 'failed' | 'left' | 'skipped'
  readonly message: string
}

/**
 * One encoded call by operation id: a step names the operation that finishes it, so the walk does not import every
 * action's Schema, and the side that runs the walk decodes the input. Local it is this process's kernel; a
 * `--remote` parent hands over its caller, so the steps run on the installation's server.
 */
export interface StepCalls {
  readonly invokeEncoded: (operationId: string, input: Schema.Json) => Effect.Effect<Schema.Json, CliFailure>
}

const ask = <A>(prompt: Prompt.Prompt<A>) =>
  Prompt.run(prompt).pipe(
    Effect.catchTag('QuitError', () => Effect.fail(cliErrors.failure('setup stopped', 'Run `mao setup` again to continue where you left off.', 'cancelled'))),
  )

const status = (calls: StepCalls, plugin?: string) =>
  calls
    .invokeEncoded(onboardingStatus.id, plugin === undefined ? {} : { plugin })
    .pipe(
      Effect.flatMap(report =>
        Schema.decodeUnknownEffect(Schema.toCodecJson(onboardingStatus.output))(report).pipe(
          Effect.mapError(() =>
            cliErrors.failure('onboarding.status answered an unexpected shape', 'Check `mao ops describe onboarding.status`.', 'operation_failed'),
          ),
        ),
      ),
    )

const Adopted = Schema.Struct({ adopted: Schema.Array(Schema.Struct({ id: Schema.String })) })
const Created = Schema.Struct({ id: Schema.String, title: Schema.String })

/**
 * What an action changed, in a few words (dogfooding F12: `✓ Adopt logins` said neither which logins nor, for `✓ Use
 * this model`, which model): the answers it ran with, and the accounts or thread its output names.
 */
const describeRun = (label: string, answers: Readonly<Record<string, string>>, output: Schema.Json) => {
  const chosen = Object.values(answers).filter(answer => answer !== '')
  const adopted = Schema.decodeUnknownOption(Adopted)(output)
  const created = Schema.decodeUnknownOption(Created)(output)
  const detail = Option.isSome(adopted)
    ? adopted.value.adopted.length === 0
      ? 'no new login'
      : adopted.value.adopted.map(account => account.id).join(', ')
    : Option.isSome(created)
      ? `"${created.value.title}" (${created.value.id})`
      : chosen.join(', ')
  return detail === '' ? label : `${label}: ${detail}`
}

/** Calls a step's action through the caller with these answers, like any other channel would. */
const runAction = (calls: StepCalls, step: OnboardingStepStatus, answers: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const action = step.action
    if (action === null) return { step: keyOf(step), outcome: 'left', message: 'no action: follow the hint' } satisfies StepOutcome
    const result = yield* Effect.result(calls.invokeEncoded(action.operation, fillTemplate(action.input, answers)))
    if (result._tag === 'Success')
      return { step: keyOf(step), outcome: 'ran', message: describeRun(action.label, answers, result.success) } satisfies StepOutcome
    const failure = cliErrors.renderError(result.failure)
    return { step: keyOf(step), outcome: 'failed', message: `${failure.message} — ${failure.hint}` } satisfies StepOutcome
  })

/** What `decide` says about one step: run its action with these answers, or this outcome without running anything. */
type Decision = { readonly _tag: 'Answers'; readonly answers: Readonly<Record<string, string>> } | { readonly _tag: 'Outcome'; readonly outcome: StepOutcome }
const answer = (answers: Readonly<Record<string, string>>): Decision => ({ _tag: 'Answers', answers })
const settle = (step: OnboardingStepStatus, outcome: StepOutcome['outcome'], message: string): Decision => ({
  _tag: 'Outcome',
  outcome: { step: keyOf(step), outcome, message },
})

const defaultsOf = (step: OnboardingStepStatus): Record<string, string> =>
  Object.fromEntries((step.action?.prompts ?? []).map(prompt => [prompt.key, prompt.default ?? '']))

/** `models.recommend agents is ["codex"]`: what the step's check answered, JSON cut short so the line stays readable. */
const observedText = (step: OnboardingStepStatus) => {
  if (step.observed === undefined) return 'the check did not answer'
  const json = JSON.stringify(step.observed.value) ?? 'null'
  const value = json.length > 80 ? `${json.slice(0, 79)}…` : json
  return `${step.observed.operation} ${step.observed.path ?? '(value)'} is ${value}`
}

/**
 * Walks the pending steps one at a time, reading the status again after each action: an earlier step (adopting a login)
 * changes what a later one offers (the models to pick from). `decide` answers one step, or leaves it.
 */
const walk = <R>(options: {
  readonly calls: StepCalls
  readonly plugin: string | undefined
  readonly decide: (step: OnboardingStepStatus) => Effect.Effect<Decision, CliFailure, R>
}) =>
  Effect.gen(function* () {
    const out = yield* Output
    const seen = new Set<string>()
    const outcomes: Array<StepOutcome> = []
    for (;;) {
      const report = yield* status(options.calls, options.plugin)
      const next = report.steps.find(step => step.status === 'todo' && !seen.has(keyOf(step)))
      if (next === undefined) return { report, outcomes }
      seen.add(keyOf(next))
      const decision = yield* options.decide(next)
      const outcome = decision._tag === 'Outcome' ? decision.outcome : yield* runAction(options.calls, next, decision.answers)
      const checked = outcome.outcome === 'ran' ? yield* status(options.calls, options.plugin) : undefined
      const after = checked?.steps.find(step => keyOf(step) === keyOf(next))
      const final: StepOutcome =
        outcome.outcome === 'ran'
          ? after?.status === 'done' || after === undefined
            ? { ...outcome, outcome: 'done' }
            : {
                ...outcome,
                message: `${outcome.message}: did not take effect (${observedText(after)}) → ${next.command ?? next.hint}`,
              }
          : outcome
      outcomes.push(final)
      yield* out.status(`  ${final.outcome === 'done' ? '✓' : final.outcome === 'failed' ? '✕' : '·'} ${final.message}`)
    }
  })

/**
 * The guided walk, for its test: `mao setup`'s behavior without a terminal or a runtime boot, on a scripted
 * `onboarding.status` and step actions.
 */
export class SetupWalk {
  static readonly walk = walk
}

/**
 * The steps an installation still owes: required ones that are `todo`, or that were skipped. Skipping records that the
 * walk stops asking; it never settles the step, so an installation that skipped its default model or its approval mode
 * is still incomplete and still exits non-zero (QA 2026-11-29, setup on Linux: skipping both required steps ended the
 * walk with `setup complete` and exit 0, while nothing answered but the offline demo and no approval mode was set).
 */
const requiredLeft = (report: OnboardingReport) => report.steps.filter(step => !step.optional && (step.status === 'todo' || step.status === 'skipped'))

/** The recommended steps still todo: they improve the setup without blocking it (connecting a real model, say). */
const recommendedLeft = (report: OnboardingReport) => report.steps.filter(step => step.status === 'todo' && step.optional)

/** The one next action of a step, as a command a person or a script can type. */
const nextAction = (step: OnboardingStepStatus) => step.command ?? step.hint

/**
 * What offers a left step next: a skipped step is not offered by a run, so the action that puts it back in the walk
 * comes first and its own command follows.
 */
const nextMove = (step: OnboardingStepStatus) => (step.status === 'skipped' ? `mao setup --unskip ${keyOf(step)}` : nextAction(step))

/**
 * An incomplete installation is a failure (exit 1), so a script or an installer can tell: the hint names the one next
 * step, never the list (QA 2026-11-28, M6 / linux 10: `mao setup` piped exited 0 while incomplete). The last sentence
 * says what this surface does next: a pipe names the walk a terminal offers, and a terminal — where the walk just
 * happened — says to run it again, since telling a person on a terminal to use a terminal was the one thing they were
 * already doing (QA 2026-11-29, setup on Linux).
 */
const incomplete = (report: OnboardingReport, ran: 'terminal' | 'pipe') =>
  Effect.gen(function* () {
    const left = requiredLeft(report)
    const next = left[0]
    if (next === undefined) return
    const skipped = next.status === 'skipped' ? ` Skipping only stopped the walk asking; the step's own action is \`${nextAction(next)}\`.` : ''
    const rest =
      ran === 'terminal'
        ? 'Run `mao setup` again to continue where you left off, or `mao --json setup` for the whole list.'
        : 'Run `mao setup` on a terminal to be walked through them in order, or `mao --json setup` for the whole list.'
    return yield* Effect.fail(
      cliErrors.failure(
        `setup is not complete: ${left.length} required step${left.length === 1 ? '' : 's'} left`,
        `Do the next one: ${nextMove(next)}.${skipped} ${rest}`,
      ),
    )
  })

/** A count a person reads: `1 step`, `3 steps`. */
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** The state a step is in, as a word a reader greps and a pipe keeps: only the word carries the meaning, never a glyph. */
const stateWord = (name: 'blocking' | 'recommended') => `${name.padEnd(11)} `

/**
 * What a pipe prints: how many steps block, would improve the setup, and are already done; then the one step to do next
 * and its one action. A blocking step comes first; with none left, the recommended one it names does not fail the run.
 * The whole list is `--json setup`'s job, or `mao setup` on a terminal's; a person looking at a pipe came for the next
 * thing to do.
 */
const nextStep = (report: OnboardingReport) =>
  Effect.gen(function* () {
    const out = yield* Output
    const blocking = requiredLeft(report)
    const recommended = recommendedLeft(report)
    const ready = report.steps.filter(step => step.status === 'done')
    const next = blocking[0] ?? recommended[0]
    if (next === undefined) return yield* out.line(`setup complete: ${plural(ready.length, 'step')} ready`)
    yield* out.line(
      `setup: ${blocking.length === 0 ? 'nothing blocking' : `${blocking.length} blocking`}, ${recommended.length} recommended, ${ready.length} ready`,
    )
    const state = blocking.length === 0 ? 'recommended' : 'blocking'
    yield* out.line(`${stateWord(state)}${keyOf(next)}\t${next.title}${next.status === 'skipped' ? ' (skipped)' : ''}`)
    yield* out.line(`  next: ${nextMove(next)}`)
    const after = state === 'blocking' ? blocking.length - 1 : 0
    if (after > 0) yield* out.line(`  ${plural(after, 'more blocking step')}, in order`)
  })

const summarize = (report: OnboardingReport) =>
  Effect.gen(function* () {
    const out = yield* Output
    const left = requiredLeft(report)
    const optional = recommendedLeft(report)
    yield* out.line(
      report.complete && left.length === 0
        ? optional.length === 0
          ? 'setup complete'
          : `setup complete; ${optional.length} recommended step${optional.length === 1 ? '' : 's'} left (\`mao setup\` on a terminal offers them)`
        : `${left.length} step${left.length === 1 ? '' : 's'} left: run \`mao setup\` again when ready (\`--skip <plugin>/<id>\` stops asking)`,
    )
  })

/**
 * The guided setup on a terminal: each pending step shows its hint and offers its action (asking for the values it
 * needs), skip, or later; skipped and finished steps are listed once. Re-running resumes where it stopped. A prompt is
 * titled by its step, since two steps can offer the same action (`ai-accounts/adopt-logins` and `harness/model-source`
 * both adopt logins), and one answer leaves every optional step that would follow, so a first run is not eleven
 * questions about extras.
 */
export const runSteps = (options: { readonly calls: StepCalls; readonly plugin?: string }) =>
  Effect.gen(function* () {
    const out = yield* Output
    /** Set by `Later, and the remaining optional steps`: every optional step after it is left without asking again. */
    const rest = yield* Ref.make(false)
    for (const step of (yield* status(options.calls, options.plugin)).steps)
      if (step.status !== 'todo') yield* out.line(`${mark(step)} ${step.title}${step.status === 'skipped' ? ' (skipped)' : ''}`)
    const walked = yield* walk({
      calls: options.calls,
      plugin: options.plugin,
      decide: step =>
        Effect.gen(function* () {
          yield* out.line(`${mark(step)} ${step.title}${step.optional ? ' (optional)' : ''}`)
          if (step.optional && (yield* Ref.get(rest))) return settle(step, 'left', 'left for later')
          yield* out.line(`  ${step.hint}`)
          if (step.command !== null) yield* out.line(`  or: ${step.command}`)
          if (step.action === null) return settle(step, 'left', 'follow the hint above')
          const action = step.action
          const choice = yield* ask(
            Prompt.Select({
              message: `${step.title}?`,
              choices: [
                // The action's own label is the first choice: the prompt already says which step this is.
                { title: action.label, value: 'run' as const },
                { title: 'Skip (stop asking)', value: 'skip' as const },
                { title: 'Later', value: 'later' as const },
                ...(step.optional ? [{ title: 'Later, and the remaining optional steps', value: 'rest' as const }] : []),
              ],
            }),
          )
          if (choice === 'rest') {
            yield* Ref.set(rest, true)
            return settle(step, 'left', 'left for later')
          }
          if (choice === 'later') return settle(step, 'left', 'left for later')
          if (choice === 'skip') {
            yield* options.calls.invokeEncoded(onboardingSkip.id, { plugin: step.plugin, id: step.id })
            return settle(step, 'skipped', `skipped (mao setup --unskip ${keyOf(step)} offers it again)`)
          }
          const answers: Record<string, string> = {}
          for (const prompt of action.prompts)
            answers[prompt.key] =
              prompt.choices.length > 0
                ? yield* ask(
                    Prompt.Select({
                      message: prompt.label,
                      // The default first: Enter takes it.
                      choices: [...prompt.choices]
                        .toSorted((left, right) => Number(right === prompt.default) - Number(left === prompt.default))
                        .map(each => ({ title: each, value: each })),
                    }),
                  )
                : yield* ask(Prompt.String({ message: prompt.label, ...(prompt.default === null ? {} : { default: prompt.default }) }))
          return answer(answers)
        }),
    })
    yield* summarize(walked.report)
    return walked.report
  })

/** `--yes`: every pending step whose `unattended` is `run` runs with its defaults; the others are left and listed. */
const runUnattended = (calls: StepCalls) =>
  walk({
    calls,
    plugin: undefined,
    decide: step =>
      Effect.succeed(
        step.unattended === 'leave'
          ? settle(step, 'left', `${keyOf(step)}: left for you (${step.command ?? step.hint})`)
          : step.action === null
            ? settle(step, 'left', `${keyOf(step)}: no action — ${step.hint}`)
            : answer(defaultsOf(step)),
      ),
  })

const listSteps = (report: OnboardingReport) =>
  Effect.gen(function* () {
    const out = yield* Output
    for (const step of report.steps) {
      yield* out.line(`${mark(step)} ${keyOf(step)}\t${step.title}${step.optional ? ' (optional)' : ''}${step.status === 'skipped' ? ' (skipped)' : ''}`)
      if (step.status === 'done' || step.status === 'skipped') continue
      yield* out.line(`    ${step.hint}`)
      if (step.command !== null) yield* out.line(`    ${step.command}`)
      if (step.action !== null) yield* out.line(`    operation: ${step.action.operation} ${JSON.stringify(step.action.input)}`)
    }
  })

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
 * `mao setup`: on a terminal, the interactive wizard; `--yes`, the unattended run (with `--json`, the outcomes and the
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
                cliErrors.failure(`${key} is not a step`, 'Name a step as <plugin>/<id>; `mao setup --json` lists them.', 'invalid_value'),
              )
            yield* kernel.invoke(onboardingSkip, { ...step, skipped }).pipe(Effect.mapError(cliErrors.renderError))
          }
        if (options.yes) {
          const walked = yield* runUnattended(calls)
          yield* render({ outcomes: walked.outcomes, report: walked.report }, Effect.andThen(listSteps(walked.report), summarize(walked.report)))
          yield* incomplete(walked.report, 'pipe')
          return walked.report
        }
        const interactive = !settings.json && (yield* stdio.stdinIsTerminal)
        if (interactive) {
          const report = yield* runSteps({ calls })
          yield* incomplete(report, 'terminal')
          return report
        }
        const report = yield* status(calls)
        yield* render(report, nextStep(report))
        yield* incomplete(report, 'pipe')
        return report
      }),
    { pluginLoad: 'once', capabilities: ['sessions', 'ai-accounts'] },
  )
