import type * as Contracts from '@maocode/plugin-manager/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, phoneTargets, settingsNote } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { ButtonStyles } from '../ui/button.ts'
import { contractValue } from './contract-value.ts'

type OnboardingStepStatus = Contracts.OnboardingStepStatus
const OnboardingReport = contractValue<Contracts.OnboardingReport>('OnboardingReport')

/**
 * The plugin-manager contract arrives with the first status read, beside the first paint: the module also carries the
 * plugin manager's operations, which only Settings needs.
 */
const contracts = Effect.promise(() => import('@maocode/plugin-manager/contracts'))

const Model = Schema.Struct({
  report: Schema.NullOr(OnboardingReport),
  /** Prompt answers by `<plugin>/<step>/<key>`. */
  answers: Schema.Record(Schema.String, Schema.String),
  /** The step whose action runs now (`<plugin>/<step>`). */
  running: Schema.String,
  /** The step shown open (`<plugin>/<step>`); `''` opens the first one left to do. Every other step is one row. */
  expanded: Schema.String,
  dismissed: Schema.Boolean,
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  Load: {},
  Loaded: { report: OnboardingReport },
  Answered: { key: Schema.String, value: Schema.String },
  Toggled: { key: Schema.String },
  Ran: { plugin: Schema.String, step: Schema.String },
  Skipped: { plugin: Schema.String, step: Schema.String, skipped: Schema.Boolean },
  Done: {},
  Dismissed: {},
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

const Load = Command.define('LoadOnboarding', {
  messages: [Message.Loaded, Message.Failed],
  execute: Effect.flatMap(contracts, ({ onboardingStatus }) => KernelClient.use(client => client.invoke(onboardingStatus, {}))).pipe(
    Effect.map(report => Message.Loaded({ report })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

const fill = (value: Schema.Json, answers: Readonly<Record<string, string>>): Schema.Json => {
  if (typeof value === 'string') return value.replace(/\{\{(\w+)\}\}/gu, (whole, key: string) => answers[key] ?? whole)
  if (Array.isArray(value)) return value.map(item => fill(item, answers))
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, answers)]))
  return value
}

/**
 * A step names its action by id: the client calls it by id with JSON in and out (the server checks it against the real
 * schema; a stand-in contract would be refused as drifted).
 */
const RunAction = Command.define('RunOnboardingAction', {
  args: { operation: Schema.String, input: Schema.Json },
  messages: [Message.Done, Message.Failed],
  execute: (args: { readonly operation: string; readonly input: Schema.Json }) =>
    KernelClient.use(client => client.invokeById(args.operation, args.input)).pipe(
      Effect.as(Message.Done()),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

/** Skipping a step (or offering it again) is the user's own setup state: `onboarding.skip`, then the list reloads. */
const SkipStep = Command.define('SkipOnboardingStep', {
  args: { plugin: Schema.String, id: Schema.String, skipped: Schema.Boolean },
  messages: [Message.Done, Message.Failed],
  execute: (args: { readonly plugin: string; readonly id: string; readonly skipped: boolean }) =>
    Effect.flatMap(contracts, ({ onboardingSkip }) => KernelClient.use(client => client.invoke(onboardingSkip, args))).pipe(
      Effect.as(Message.Done()),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const stepKey = (step: OnboardingStepStatus) => `${step.plugin}/${step.id}`

const answersOf = (model: Model, step: OnboardingStepStatus) =>
  Object.fromEntries((step.action?.prompts ?? []).map(prompt => [prompt.key, model.answers[`${stepKey(step)}/${prompt.key}`] ?? prompt.default ?? '']))

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Load: () => ({ model, commands: [Load()] }),
    Loaded: ({ report }) => ({ model: { ...model, report, running: '' } }),
    Answered: ({ key, value }) => ({ model: { ...model, answers: { ...model.answers, [key]: value } } }),
    Toggled: ({ key }) => ({ model: { ...model, expanded: openStep(model) === key ? '-' : key } }),
    Ran: ({ plugin, step }) => {
      const found = model.report?.steps.find(each => each.plugin === plugin && each.id === step)
      if (found === undefined || found.action === null) return { model }
      return {
        model: { ...model, running: stepKey(found), error: '' },
        commands: [RunAction({ operation: found.action.operation, input: fill(found.action.input, answersOf(model, found)) })],
      }
    },
    Skipped: ({ plugin, step, skipped }) => ({
      model: { ...model, running: `${plugin}/${step}`, error: '' },
      commands: [SkipStep({ plugin, id: step, skipped })],
    }),
    Done: () => ({ model, commands: [Load()] }),
    Dismissed: () => ({ model: { ...model, dismissed: true } }),
    Failed: ({ message: error }) => ({ model: { ...model, running: '', error } }),
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    // A plugin enabled or configured elsewhere may complete (or add) a step.
    generations: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
            Stream.drop(1),
            Stream.map(() => Message.Load()),
            Stream.catch(() => Stream.empty),
          ),
      },
    ),
  }))

const markBase = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: 'none',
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
    phone: { marginBlock: 1.5, padding: 2 },
  }),
  head: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
  steps: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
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
  foot: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1, phone: { '& button': { minHeight: '44px' } } }),
}

const ActionStyle = ButtonStyles.primarySm
const SkipStyle = ButtonStyles.ghostSm

const glyph = { done: '✓', todo: '', unavailable: '–', skipped: '↷' } as const

const promptsView = (model: Model, step: OnboardingStepStatus, h: HtmlBuilder<Message>): ReadonlyArray<Html> =>
  (step.action?.prompts ?? []).map(prompt => {
    const key = `${stepKey(step)}/${prompt.key}`
    const value = model.answers[key] ?? prompt.default ?? ''
    const id = `onboarding-${step.plugin}-${step.id}-${prompt.key}`
    return prompt.choices.length > 0
      ? h.select(
          [h.Id(id), h.AriaLabel(prompt.label), h.Class(styles.field), h.OnChange(next => Message.Answered({ key, value: next }))],
          prompt.choices.map(choice => h.option([h.Value(choice), h.Selected(choice === value)], [choice])),
        )
      : h.input([
          h.Type('text'),
          h.Id(id),
          h.AriaLabel(prompt.label),
          h.Placeholder(prompt.label),
          h.Class(styles.field),
          h.Value(value),
          h.OnInput(next => Message.Answered({ key, value: next })),
        ])
  })

/** The step shown open: the one the user opened, else the first one left to do (`-` after closing it: none). */
const openStep = (model: Model): string => {
  if (model.expanded !== '') return model.expanded
  const first = model.report?.steps.find(step => step.status === 'todo')
  return first === undefined ? '' : stepKey(first)
}

const stepDetails = (model: Model, step: OnboardingStepStatus, h: HtmlBuilder<Message>): ReadonlyArray<Html> => [
  h.p([h.Class(styles.hint)], [step.hint]),
  ...(step.status === 'todo' && step.action !== null
    ? [
        h.div(
          [h.Class(styles.prompts)],
          [
            ...promptsView(model, step, h),
            Button.view(
              {
                label: model.running === stepKey(step) ? 'Working…' : step.action.label,
                style: ActionStyle,
                disabled: model.running !== '',
                onClick: Message.Ran({ plugin: step.plugin, step: step.id }),
                attributes: { button: [h.Id(`onboarding-run-${step.plugin}-${step.id}`)] },
              },
              h,
            ),
            Button.view(
              {
                label: 'Skip',
                style: SkipStyle,
                disabled: model.running !== '',
                onClick: Message.Skipped({ plugin: step.plugin, step: step.id, skipped: true }),
                attributes: { button: [h.Id(`onboarding-skip-${step.plugin}-${step.id}`)] },
              },
              h,
            ),
          ],
        ),
      ]
    : []),
  ...(step.status === 'skipped'
    ? [
        h.div(
          [h.Class(styles.prompts)],
          [
            Button.view(
              {
                label: 'Offer again',
                style: SkipStyle,
                disabled: model.running !== '',
                onClick: Message.Skipped({ plugin: step.plugin, step: step.id, skipped: false }),
                attributes: { button: [h.Id(`onboarding-unskip-${step.plugin}-${step.id}`)] },
              },
              h,
            ),
          ],
        ),
      ]
    : []),
  ...(step.command === null ? [] : [h.span([h.Class(styles.command)], [step.command])]),
]

/**
 * One step: a row with its mark and title that opens or closes it. Only one step is open at a time, so the checklist
 * and the composer under it fit the first screen; a done step opens to its hint and command.
 */
const stepView = (model: Model, step: OnboardingStepStatus, h: HtmlBuilder<Message>) => {
  const key = stepKey(step)
  const open = openStep(model) === key
  return h.keyed('li')(
    key,
    [h.Class(styles.step), h.DataAttribute('step', key), h.DataAttribute('status', step.status), h.DataAttribute('open', String(open))],
    [
      h.div(
        [h.Class(styles.body)],
        [
          h.button(
            [
              h.Type('button'),
              h.Class(styles.toggle),
              h.Id(`onboarding-toggle-${step.plugin}-${step.id}`),
              h.AriaExpanded(open),
              h.OnClick(Message.Toggled({ key })),
            ],
            [
              h.span([h.Class(marks[step.status]), h.AriaHidden(true)], [glyph[step.status]]),
              h.span([h.Class(styles.stepTitle)], [step.title, step.optional ? ' (optional)' : '']),
            ],
          ),
          ...(open ? [h.div([h.Class(styles.details)], stepDetails(model, step, h))] : []),
        ],
      ),
    ],
  )
}

const view = defineView<Model, Message>((model, h) => {
  const report = model.report
  if (report === null || report.complete || model.dismissed) return h.div([h.Id('onboarding'), h.Hidden(true)], [])
  return h.section(
    [h.Id('onboarding'), h.Class(classes(styles.card, phoneTargets)), h.AriaLabelledBy('onboarding-title')],
    [
      h.div(
        [h.Class(styles.head)],
        [
          h.h2([h.Id('onboarding-title'), h.Class(styles.title)], ['Set up maocode']),
          h.p([h.Class(settingsNote)], [`${report.steps.filter(step => step.status === 'done').length} of ${report.steps.length} done`]),
        ],
      ),
      h.ul(
        [h.Class(styles.steps)],
        report.steps.map(step => stepView(model, step, h)),
      ),
      ...(model.error === '' ? [] : [h.p([h.Id('onboarding-error'), h.Class(inlineError), h.Role('alert')], [model.error])]),
      h.div(
        [h.Class(styles.foot)],
        [Button.view({ label: 'Skip for now', style: SkipStyle, onClick: Message.Dismissed(), attributes: { button: [h.Id('onboarding-skip')] } }, h)],
      ),
    ],
  )
})

/**
 * The first-run screen: `onboarding.status` as a checklist (trust, adopting CLI logins, a default model, approvals,
 * the network sandbox, session archives, a first thread), with the action that fixes each step and a per-step skip
 * (`onboarding.skip`, reversible). Shown on the empty page until every required step is done or skipped.
 */
export const Onboarding = Bundle.make('Onboarding', {
  Model,
  Message,
  init: () => ({ model: { report: null, answers: {}, running: '', expanded: '', dismissed: false, error: '' }, commands: [Load()] }),
  update,
  subscriptions,
  view,
})

export type OnboardingModel = Model
