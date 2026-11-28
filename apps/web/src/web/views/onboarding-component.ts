import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { OnboardingReport, type OnboardingStepStatus, onboardingSkip, onboardingStatus } from '@maocode/plugin-manager/contracts'
import { Context, Effect, Option, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { Accounts } from './accounts-component.ts'

/**
 * The first-run screen (`plans/onboarding.md`, chunk F) as an Effect UI component: `onboarding.status` as a short
 * checklist where the essentials come first, the extras fold under "More (optional)", the finished steps fold into one
 * line, and exactly one step is open with its one action. The palette hint is the last row, so the card teaches the
 * shortcut that reaches everything else. Optional steps never block: the card is a suggestion, the composer under it
 * works whatever it says. It reads and writes through `onboarding.*` only.
 */

/** What a first run must decide before maocode can answer, in the order the report already sorts them. */
const essentialKeys: ReadonlySet<string> = new Set([
  'harness/trust',
  'ai-accounts/adopt-logins',
  'harness/model-source',
  'harness/default-model',
  'harness/approvals',
])

const stepKey = (step: OnboardingStepStatus) => `${step.plugin}/${step.id}`

const isEssential = (step: OnboardingStepStatus) => essentialKeys.has(stepKey(step))

/**
 * The steps that connect an account render the Accounts view inline (chunk I4): the user adopts the login found on this
 * machine in place, and the checklist re-reads when the account write lands, so the step turns done only once
 * `models.recommend` reports a usable model.
 */
const accountsSteps: ReadonlySet<string> = new Set(['ai-accounts/adopt-logins', 'harness/model-source'])

const glyph = { done: '✓', todo: '', unavailable: '–', skipped: '↷' } as const

/** The palette key on the user's platform: what the shell's `Mod` resolves to. */
const commandKey = (): string => (/mac|iphone|ipad/iu.test(`${navigator.platform} ${navigator.userAgent}`) ? '⌘K' : 'Ctrl+K')

const fill = (value: Schema.Json, answers: Readonly<Record<string, string>>): Schema.Json => {
  if (typeof value === 'string') return value.replace(/\{\{(\w+)\}\}/gu, (whole, key: string) => answers[key] ?? whole)
  if (Array.isArray(value)) return value.map(item => fill(item, answers))
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, answers)]))
  return value
}

const OnboardingModel = Schema.Struct({
  report: Schema.NullOr(OnboardingReport),
  /** Prompt answers by `<plugin>/<step>/<key>`. */
  answers: Schema.Record(Schema.String, Schema.String),
  /** The step whose action runs now (`<plugin>/<step>`). */
  running: Schema.String,
  /** The step the user opened; `''` opens the first essential left to do, `'-'` closes every step. */
  expanded: Schema.String,
  /** "✓ N done" expanded to the finished steps. */
  showDone: Schema.Boolean,
  /** "More (optional)" expanded to the non-essential steps. */
  showExtras: Schema.Boolean,
  dismissed: Schema.Boolean,
  error: Schema.String,
})

export const OnboardingEvents = UiSchema.TaggedEnum({ Dismissed: {} })
type OnboardingEvents = typeof OnboardingEvents.Type

export const OnboardingMessage = UiSchema.TaggedEnum({
  Loaded: { report: OnboardingReport },
  Failed: { message: Schema.String },
  Answered: { key: Schema.String, value: Schema.String },
  Toggled: { key: Schema.String },
  ToggledDone: {},
  ToggledExtras: {},
  Ran: { plugin: Schema.String, step: Schema.String },
  Skipped: { plugin: Schema.String, step: Schema.String, skipped: Schema.Boolean },
  Done: {},
  Dismissed: {},
  Generation: {},
  AccountsChanged: {},
})
type OnboardingMessage = typeof OnboardingMessage.Type

const failed = (error: unknown) => Effect.succeed(OnboardingMessage.Failed({ message: describeError(error) }))

type Kernel = Context.Service.Shape<typeof KernelClient>

/** The whole checklist; a generation change means a plugin was enabled or configured, which may complete a step. */
const readReport = (client: Kernel) =>
  client.invoke(onboardingStatus, {}).pipe(
    Effect.match({
      onSuccess: report => OnboardingMessage.Loaded({ report }),
      onFailure: error => OnboardingMessage.Failed({ message: describeError(error) }),
    }),
  )

export class LoadOnboarding extends Command.Service<LoadOnboarding>()('onboarding/Load', {
  args: {},
  success: OnboardingMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () => readReport(client)
    }),
  )
}

/**
 * A step names its action by id: the client calls it by id with JSON in and out (the server checks it against the real
 * schema; a stand-in contract would be refused as drifted).
 */
export class RunOnboardingAction extends Command.Service<RunOnboardingAction>()('onboarding/RunAction', {
  args: { operation: Schema.String, input: Schema.Json },
  success: OnboardingMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ operation, input }: { readonly operation: string; readonly input: Schema.Json }) =>
        client.invokeById(operation, input).pipe(
          Effect.as(OnboardingMessage.Done()),
          Effect.catch(error => failed(error)),
        )
    }),
  )
}

/** Skipping a step (or offering it again) is the user's own setup state: `onboarding.skip`, then the list reloads. */
export class SkipOnboardingStep extends Command.Service<SkipOnboardingStep>()('onboarding/SkipStep', {
  args: { plugin: Schema.String, step: Schema.String, skipped: Schema.Boolean },
  success: OnboardingMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ plugin, step, skipped }: { readonly plugin: string; readonly step: string; readonly skipped: boolean }) =>
        client.invoke(onboardingSkip, { plugin, id: step, skipped }).pipe(
          Effect.as(OnboardingMessage.Done()),
          Effect.catch(error => failed(error)),
        )
    }),
  )
}

const markBase = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '22px',
  height: '22px',
  borderRadius: 'round',
  fontSize: 'xs',
} as const

const marks = {
  done: css.class(markBase, { backgroundColor: 'success-subtle', color: 'success-ink' }),
  todo: css.class(markBase, { borderWidth: '1px', borderStyle: 'solid', borderColor: 'border-strong', color: 'fg-muted' }),
  unavailable: css.class(markBase, { backgroundColor: 'bg-muted', color: 'fg-subtle' }),
  skipped: css.class(markBase, { backgroundColor: 'bg-muted', color: 'fg-subtle' }),
}

const styles = {
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    width: '100%',
    maxWidth: '560px',
    marginInline: 'auto',
    marginBlock: 3,
    padding: 3,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'xl',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    boxSizing: 'border-box',
    phone: { marginBlock: 1, gap: 1.5, padding: 2 },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  headActions: css.class({ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
  steps: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  // The UA's `[hidden] { display: none }` loses to the author's `display: flex` above: a folded list says it itself.
  folded: css.class({ '&[hidden]': { display: 'none' } }),
  step: css.class({ display: 'flex', gap: 1.25, alignItems: 'flex-start' }),
  toggle: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    width: '100%',
    minHeight: '32px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  }),
  foldToggle: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
  }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, flex: 1, minWidth: 0 }),
  // The details line up under the title, past the mark (22 px) and the gap.
  details: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, paddingLeft: 4, paddingBottom: 1 }),
  stepTitle: css.class({ fontSize: 'md', fontWeight: 'medium', '[data-status="done"] &': { color: 'fg-muted' } }),
  hint: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  // A command is copied whole: it scrolls inside its own line instead of breaking mid-JSON.
  command: css.class({
    display: 'block',
    fontFamily: 'mono',
    fontSize: 'xs',
    color: 'fg-muted',
    whiteSpace: 'pre',
    overflowX: 'auto',
    scrollbarWidth: 'thin',
    maxWidth: '100%',
  }),
  prompts: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', phone: { '& button': { minHeight: '44px' } } }),
  field: css.class({
    boxSizing: 'border-box',
    flex: 1,
    minWidth: '140px',
    minHeight: '32px',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    _focus: { borderColor: 'border-strong' },
    // A phone gives each field its own line, so a select or a key name is never cut to four letters.
    phone: { minHeight: '44px', flexBasis: '100%' },
  }),
  shortcut: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'xs', fontFamily: 'mono' }),
  inline: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
}

/**
 * What the page hands the card: the checklist it read, as the JSON the operation answered with. The shell holds it as
 * `Schema.Json`, so the plugin-manager contract loads with the card and never with the page
 * (`bundle-budget.test.ts` pins that); the card decodes it here, once, and draws the report.
 */
const OnboardingProps = Schema.Struct({
  report: Schema.String,
  /** The person already dismissed it: a host that remounts the card (a write landed) must not bring it back. */
  dismissed: Schema.optionalKey(Schema.Boolean),
})

/** The card's props, decoded: the JSON the page handed over, once, into the report the card draws. */
const decodeProps = (props: typeof OnboardingProps.Type) => ({
  report: Schema.decodeUnknownOption(Schema.fromJsonString(Schema.NullOr(OnboardingReport)))(props.report).pipe(Option.getOrNull),
})

const OnboardingDef = Html.component({
  name: 'Onboarding',
  props: OnboardingProps,
  model: OnboardingModel,
  message: OnboardingMessage,
  events: OnboardingEvents,
})

type H = Html.H<OnboardingMessage>
type Model = typeof OnboardingModel.Type
type Step = OnboardingStepStatus

const answersOf = (model: Model, step: Step) =>
  Object.fromEntries((step.action?.prompts ?? []).map(prompt => [prompt.key, model.answers[`${stepKey(step)}/${prompt.key}`] ?? prompt.default ?? '']))

/** The step shown open: the one the user opened, else the first essential left to do; `'-'` closes every step. */
const openStep = (model: Model): string => {
  if (model.expanded !== '') return model.expanded === '-' ? '' : model.expanded
  const first = model.report?.steps.find(step => isEssential(step) && step.status === 'todo')
  return first === undefined ? '' : stepKey(first)
}

const promptsView = (model: Model, step: Step, h: H) =>
  (step.action?.prompts ?? []).map(prompt => {
    const key = `${stepKey(step)}/${prompt.key}`
    const value = model.answers[key] ?? prompt.default ?? ''
    const id = `onboarding-${step.plugin}-${step.id}-${prompt.key}`
    return prompt.choices.length > 0
      ? h.select
          .attr('id', id)
          .attr('aria-label', prompt.label)
          .class(styles.field)
          .on('change', ({ value: next }) => OnboardingMessage.Answered({ key, value: next }))
          .value(value)
          .children(...prompt.choices.map(choice => h.option.attr('value', choice).children(choice)))
      : h.input
          .attr('id', id)
          .attr('type', 'text')
          .attr('aria-label', prompt.label)
          .attr('placeholder', prompt.label)
          .class(styles.field)
          .value(value)
          .on('input', ({ value: next }) => OnboardingMessage.Answered({ key, value: next }))
  })

const stepDetails = (model: Model, step: Step, h: H) => [
  h.p.class(styles.hint).children(step.hint),
  // An account step draws the same Accounts view Settings does, so adopting a login never leaves the card.
  ...(step.status === 'todo' && accountsSteps.has(stepKey(step))
    ? [
        h.div
          .attr('data-inline-accounts', stepKey(step))
          .class(styles.inline)
          .children(Accounts(h, { props: { scope: 'onboarding-accounts' }, onEmit: () => OnboardingMessage.AccountsChanged() })),
      ]
    : []),
  ...(step.status === 'todo' && step.action !== null && !accountsSteps.has(stepKey(step))
    ? [
        h.div.class(styles.prompts).children(
          ...promptsView(model, step, h),
          Button(h, {
            props: { type: 'button', disabled: model.running !== '' },
            onPress: OnboardingMessage.Ran({ plugin: step.plugin, step: step.id }),
          })
            .attr('id', `onboarding-run-${step.plugin}-${step.id}`)
            .class(buttonClasses.primarySm)
            .children(model.running === stepKey(step) ? 'Working…' : step.action.label),
          Button(h, {
            props: { type: 'button', disabled: model.running !== '' },
            onPress: OnboardingMessage.Skipped({ plugin: step.plugin, step: step.id, skipped: true }),
          })
            .attr('id', `onboarding-skip-${step.plugin}-${step.id}`)
            .class(buttonClasses.ghostSm)
            .children('Skip'),
        ),
      ]
    : []),
  ...(step.status === 'skipped'
    ? [
        Button(h, {
          props: { type: 'button', disabled: model.running !== '' },
          onPress: OnboardingMessage.Skipped({ plugin: step.plugin, step: step.id, skipped: false }),
        })
          .attr('id', `onboarding-unskip-${step.plugin}-${step.id}`)
          .class(buttonClasses.ghostSm)
          .children('Offer again'),
      ]
    : []),
  ...(step.command === null ? [] : [h.span.class(styles.command).children(step.command)]),
]

/** One step: a row with its mark and title that opens or closes it; only one step is open at a time. */
const stepView = (model: Model, step: Step, h: H) => {
  const key = stepKey(step)
  const open = openStep(model) === key
  return h.li
    .key(key)
    .attr('data-step', key)
    .attr('data-status', step.status)
    .attr('data-open', open ? 'true' : 'false')
    .attr('data-essential', isEssential(step) ? 'true' : 'false')
    .class(styles.step)
    .children(
      h.div.class(styles.body).children(
        h.button
          .attr('type', 'button')
          .attr('id', `onboarding-toggle-${step.plugin}-${step.id}`)
          .attr('aria-expanded', open ? 'true' : 'false')
          .class(styles.toggle)
          .on('click', () => OnboardingMessage.Toggled({ key }))
          .children(
            h.span.attr('aria-hidden', 'true').class(marks[step.status]).children(glyph[step.status]),
            h.span.class(styles.stepTitle).children(step.title),
          ),
        open ? h.div.class(styles.details).children(...stepDetails(model, step, h)) : null,
      ),
    )
}

/** A fold: one line naming what it holds, and its rows hidden until it is opened. */
const fold = (options: {
  readonly id: string
  readonly toggle: string
  readonly label: string
  readonly open: boolean
  readonly onToggle: OnboardingMessage
  readonly steps: ReadonlyArray<Step>
  readonly model: Model
  readonly h: H
}) =>
  options.steps.length === 0
    ? null
    : options.h.div.children(
        options.h.button
          .attr('type', 'button')
          .attr('id', options.toggle)
          .attr('aria-expanded', options.open ? 'true' : 'false')
          .attr('aria-controls', options.id)
          .class(styles.foldToggle)
          .on('click', () => options.onToggle)
          .children(options.label),
        options.h.ol
          .attr('id', options.id)
          .attr('hidden', options.open ? undefined : '')
          .class(classes(styles.steps, styles.folded))
          .children(...options.steps.map(step => stepView(options.model, step, options.h))),
      )

const view = (h: H, model: Model) => {
  const report = model.report
  if (report === null || report.complete || model.dismissed) return h.section.attr('id', 'onboarding').attr('hidden', '').children()
  const steps = report.steps
  const done = steps.filter(step => step.status === 'done')
  const pending = steps.filter(step => isEssential(step) && step.status !== 'done')
  const extras = steps.filter(step => !isEssential(step) && step.status !== 'done')
  return h.section
    .attr('id', 'onboarding')
    .attr('aria-labelledby', 'onboarding-title')
    .class(classes(styles.card, phoneTargets))
    .children(
      h.div.class(styles.head).children(
        h.h2.attr('id', 'onboarding-title').class(styles.title).children('Set up maocode'),
        h.div.class(styles.headActions).children(
          h.span.attr('id', 'onboarding-progress').class(settingsNote).children(`${done.length} of ${steps.length} done`),
          Button(h, { props: { type: 'button' }, onPress: OnboardingMessage.Dismissed() })
            .attr('id', 'onboarding-skip')
            .class(buttonClasses.ghostSm)
            .children('Skip for now'),
        ),
      ),
      h.ol
        .attr('id', 'onboarding-essentials')
        .class(styles.steps)
        .children(...pending.map(step => stepView(model, step, h))),
      fold({
        id: 'onboarding-done',
        toggle: 'onboarding-done-toggle',
        label: `✓ ${done.length} done`,
        open: model.showDone,
        onToggle: OnboardingMessage.ToggledDone(),
        steps: done,
        model,
        h,
      }) ?? null,
      fold({
        id: 'onboarding-optional',
        toggle: 'onboarding-more-toggle',
        label: 'More (optional)',
        open: model.showExtras,
        onToggle: OnboardingMessage.ToggledExtras(),
        steps: extras,
        model,
        h,
      }) ?? null,
      model.error === '' ? null : h.p.attr('id', 'onboarding-error').attr('role', 'alert').class(inlineError).children(model.error),
      h.p.attr('id', 'onboarding-shortcut').class(styles.shortcut).children(`Press ${commandKey()}: every action is here`),
    )
}

export const OnboardingNoDeps = OnboardingDef.make({
  init: $ =>
    $.set({
      report: decodeProps($.props).report,
      answers: {},
      running: '',
      expanded: '',
      showDone: false,
      showExtras: false,
      dismissed: $.props.dismissed === true,
      error: '',
    }).run(LoadOnboarding.make()),
  update: {
    Loaded: ($, { report }) => $.evolve({ report, running: '', error: '' }),
    Failed: ($, { message }) => $.evolve({ running: '', error: message }),
    Answered: ($, { key, value }) => $.evolve({ answers: current => ({ ...current, [key]: value }) }),
    Toggled: ($, { key }) => $.evolve({ expanded: () => (openStep($.model) === key ? '-' : key) }),
    ToggledDone: $ => $.evolve({ showDone: open => !open }),
    ToggledExtras: $ => $.evolve({ showExtras: open => !open }),
    Ran: ($, { plugin, step }) => {
      const found = ($.model.report?.steps ?? []).find(each => each.plugin === plugin && each.id === step)
      if (found === undefined || found.action === null) return $.evolve({})
      return $.evolve({ running: stepKey(found), error: '' }).run(
        RunOnboardingAction.make({ operation: found.action.operation, input: fill(found.action.input, answersOf($.model, found)) }),
      )
    },
    Skipped: ($, { plugin, step, skipped }) => $.evolve({ running: `${plugin}/${step}`, error: '' }).run(SkipOnboardingStep.make({ plugin, step, skipped })),
    Done: $ => $.run(LoadOnboarding.make()),
    Dismissed: $ => $.evolve({ dismissed: true }).emit(OnboardingEvents.Dismissed()),
    Generation: $ => $.run(LoadOnboarding.make()),
    AccountsChanged: $ => $.run(LoadOnboarding.make()),
  },
  subscriptions: () => [
    Subscription.make(
      'generations',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
        Stream.drop(1),
        Stream.map(() => OnboardingMessage.Generation()),
        Stream.catch(() => Stream.empty),
      ),
    ),
  ],
  view: (h, model) => view(h, model),
})

/** The card on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Onboarding = OnboardingNoDeps.pipe(Component.provide([LoadOnboarding.layer, RunOnboardingAction.layer, SkipOnboardingStep.layer]))
