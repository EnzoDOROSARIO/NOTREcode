import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

const OnboardingStep = Schema.Struct({
  plugin: Schema.String,
  id: Schema.String,
  title: Schema.String,
  status: Schema.Literals(['done', 'todo', 'unavailable', 'skipped']),
  optional: Schema.Boolean,
  hint: Schema.String,
  command: Schema.NullOr(Schema.String),
})

const OnboardingReport = Schema.Struct({
  complete: Schema.Boolean,
  steps: Schema.Array(OnboardingStep),
})

type OnboardingStep = Schema.Schema.Type<typeof OnboardingStep>

const RowKey = Schema.Struct({ plugin: Schema.String, id: Schema.String })

const keyOf = (step: OnboardingStep) => `${step.plugin}/${step.id}`
const stepOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data)

/**
 * What runs a step: its own command when it declares one, else `mao setup`, the wizard that walks the same steps. A step
 * never leaves the terminal without something to type — the hint explains, this answers.
 */
const commandOf = (step: OnboardingStep) => step.command ?? 'mao setup'

/**
 * What a fresh thread pane says instead of ` no threads yet`: the one next step and the command that runs it, from the
 * same `onboarding.status` report the web card draws. `null` once every required step is answered, so the pane keeps its
 * own line. The shell draws it (`apps/tui/src/app/view.ts`) once it holds the report, which is the lead's hunk; the
 * string and the screen it comes from are proved in `apps/tui/test/screen-setup.test.ts`.
 */
export const setupLine = (output: Schema.Json): string | null => {
  const next = nextStep(output)
  return next === null ? null : `Set up maocode: ${next.title} — ${commandOf(next)}`
}

/** The step the next press is spent on: the first required one left, else the first optional one. */
export const nextStep = (output: Schema.Json): OnboardingStep | null => {
  const steps = ScreenSpecs.decode(OnboardingReport, output).steps.filter(step => step.status === 'todo')
  return steps.find(step => !step.optional) ?? steps[0] ?? null
}

/** What a step reads as at a glance: answered, left to do, left alone, or not checkable here. */
const glyphs = { done: '✓', todo: '○', skipped: '·', unavailable: '?' } satisfies Record<OnboardingStep['status'], string>

/** The section title a status falls in, in the words the web card uses for the same state. */
const sections = { todo: 'to do', done: 'done', skipped: 'skipped', unavailable: 'cannot check here' } satisfies Record<OnboardingStep['status'], string>

/**
 * Every step this installation's plugins and the harness declare, the work left first and a required step above an
 * optional one, so the first row is the one the next press is spent on. The detail leads with the command that answers
 * the step — the part a terminal cuts last — and then says what the step is for.
 */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const steps = ScreenSpecs.decode(OnboardingReport, output).steps
  const order: ReadonlyArray<OnboardingStep['status']> = ['todo', 'done', 'skipped', 'unavailable']
  const ranked = steps
    .map((step, index) => ({ step, index }))
    .sort(
      (left, right) =>
        order.indexOf(left.step.status) - order.indexOf(right.step.status) ||
        Number(left.step.optional) - Number(right.step.optional) ||
        left.index - right.index,
    )
    .map(entry => entry.step)
  return ranked.map(step => ({
    key: keyOf(step),
    label: `${glyphs[step.status]} ${step.title}`,
    detail: `${step.optional ? 'optional · ' : ''}${commandOf(step)} · ${step.hint}`,
    section: sections[step.status],
    data: { plugin: step.plugin, id: step.id },
  }))
}

/**
 * What setup still wants, in the web card's own words (`apps/web/src/web/views/onboarding-component.ts`): `s` skips the
 * picked step, `o` offers a skipped one again, and `u` adopts the CLI logins already on this machine for the steps that
 * connect an account. Each key is one typed operation on the picked row, and reloading re-reads the report, so a step
 * moves between the sections as it is answered.
 */
export const setupScreen: ScreenSpec = {
  id: 'setup',
  title: 'Setup',
  slash: 'setup',
  load: { operation: 'onboarding.status', input: () => ({}) },
  rows,
  actions: [
    {
      key: 's',
      label: 'Skip',
      operation: 'onboarding.skip',
      input: row => ({ ...stepOf(row), skipped: true }),
      confirm: false,
      after: 'reload',
    },
    {
      key: 'o',
      label: 'Offer again',
      operation: 'onboarding.skip',
      input: row => ({ ...stepOf(row), skipped: false }),
      confirm: false,
      after: 'reload',
    },
    {
      // The web card draws this inside its account steps: adopt the logins this machine already has, then the step's own
      // check decides whether it is done (`accounts.adopt` answers what it adopted and what it left alone).
      key: 'u',
      label: 'Use this login',
      operation: 'accounts.adopt',
      input: () => ({}),
      confirm: true,
      after: 'reload',
    },
  ],
}
