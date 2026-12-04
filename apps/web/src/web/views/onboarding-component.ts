import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { DiscoverEntry } from '@maocode/discover-ui/catalog'
import { SelectField } from '@maocode/web-plugin/select-field'
import { OnboardingReport, type OnboardingStepStatus, onboardingSkip, onboardingStatus } from '@maocode/plugin-manager/contracts'
import { Context, Effect, Layer, Option, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { type CatalogUnreachable, catalogUrl, readCatalog } from '../catalog-read.ts'
import { classes, inlineError, phoneTargets, settingsNote } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { Ui } from '../ui/parts.ts'
import { Accounts } from '@maocode/ai-accounts/ui/accounts'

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
  /**
   * The shared catalog projection's entries by plugin id: a plugin step shows its plugin's own feature lines from here,
   * the same projection Discover reads. Empty until the page's `catalog.json` answered, and on a build that serves none.
   */
  features: Schema.Record(Schema.String, DiscoverEntry),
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
  /** One line (title, progress, Continue): the card folds once a thread exists, as DSH's onboarding checklist does. */
  collapsed: Schema.Boolean,
  error: Schema.String,
})

export const OnboardingEvents = UiSchema.TaggedEnum({ Dismissed: {} })
type OnboardingEvents = typeof OnboardingEvents.Type

export const OnboardingMessage = UiSchema.TaggedEnum({
  /** The checklist, and the shared catalog projection's entries by plugin id (empty on a build that serves none). */
  Loaded: {
    report: OnboardingReport,
    features: Schema.optionalKey(Schema.Record(Schema.String, DiscoverEntry)),
  },
  Failed: { message: Schema.String },
  Answered: { key: Schema.String, value: Schema.String },
  Toggled: { key: Schema.String },
  ToggledDone: {},
  ToggledExtras: {},
  Ran: { plugin: Schema.String, step: Schema.String },
  Skipped: { plugin: Schema.String, step: Schema.String, skipped: Schema.Boolean },
  Done: {},
  Dismissed: {},
  Expanded: {},
  Generation: {},
  AccountsChanged: {},
})
type OnboardingMessage = typeof OnboardingMessage.Type

const failed = (error: unknown) => Effect.succeed(OnboardingMessage.Failed({ message: describeError(error) }))

type Kernel = Context.Service.Shape<typeof KernelClient>

/**
 * The shared catalog projection, read with the card (`catalog-read.ts`): a plugin step then says what its plugin does
 * for you, where it lives and how to try it, in the lines Discover shows (`VISION.md` §2.12) — one catalog, never a
 * second list written for the card. It loads with the card's chunk, never with the entry chunk
 * (`bundle-budget.test.ts`), and it reads through the `HttpClient` the card's mount provides.
 */
const readFeatures = (): Effect.Effect<Readonly<Record<string, DiscoverEntry>>, CatalogUnreachable, HttpClient.HttpClient> =>
  readCatalog(catalogUrl()).pipe(Effect.map(catalog => Object.fromEntries(catalog.entries.map(entry => [entry.id, entry]))))

/**
 * The whole checklist, and the catalog its steps read: a generation change means a plugin was enabled or configured,
 * which may complete a step. Both reads answer once, so the card never draws a step's details without its plugin's own
 * lines. A build that serves no catalog (a checkout without `node --run docs:build`) keeps the checklist, without the
 * plugins' lines: Discover says how to build it, the first-run card does not.
 */
const readReport = (client: Kernel) =>
  Effect.all({ report: client.invoke(onboardingStatus, {}), catalog: readFeatures().pipe(Effect.result) }, { concurrency: 'unbounded' }).pipe(
    Effect.match({
      onSuccess: ({ report, catalog }) =>
        catalog._tag === 'Success' ? OnboardingMessage.Loaded({ report, features: catalog.success }) : OnboardingMessage.Loaded({ report }),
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
      const http = yield* HttpClient.HttpClient
      return () => readReport(client).pipe(Effect.provideService(HttpClient.HttpClient, http))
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
  // The plugin's own list: one row per feature, its title, the summary that says how to try it, and where it lives.
  features: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0, padding: 0, listStyle: 'none' }),
  feature: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  featureTitle: css.class({ fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  featureSummary: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  featureSurfaces: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  featureMore: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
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
  choice: css.class({ flex: 1, minWidth: '140px', phone: { flexBasis: '100%' } }),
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
  shortcut: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'xs' }),
  collapsed: css.class({
    flexDirection: 'row',
    alignItems: 'center',
    gap: 1.5,
    marginBlock: 1,
    paddingBlock: 1,
    paddingInline: 2,
    phone: { marginBlock: 1, gap: 1, paddingBlock: 1, paddingInline: 1.5 },
  }),
  collapsedTitle: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    margin: 0,
    fontSize: 'md',
    fontWeight: 'medium',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  // A narrow pane keeps the title and the two actions on the line; the count is in the card once it opens.
  collapsedProgress: css.class({ flex: 'none', paneNarrow: { display: 'none' } }),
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
  /** A thread exists already: the card starts folded to one line, so the composer under it is the page's first thing. */
  compact: Schema.optionalKey(Schema.Boolean),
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
      ? h.div.class(styles.choice).children(
          SelectField(h, {
            key: id,
            props: { id, label: prompt.label, value, options: prompt.choices.map(choice => ({ value: choice, label: choice })), wide: true },
            onEmit: { Changed: ({ value: next }) => OnboardingMessage.Answered({ key, value: next }) },
          }),
        )
      : h.input
          .attr('id', id)
          .attr('type', 'text')
          .attr('aria-label', prompt.label)
          .attr('placeholder', prompt.label)
          .class(styles.field)
          .value(value)
          .on('input', ({ value: next }) => OnboardingMessage.Answered({ key, value: next }))
  })

/** A card says what a plugin does, not its whole catalog: three lines, then where the rest of them live. */
const shownFeatures = 3

/** How a surface reads in a feature's "where it lives": the catalog's own names, said in the reader's words. */
const surfaceReads = new Map([
  ['web', 'Web'],
  ['cli', 'CLI'],
  ['tui', 'TUI'],
  ['agent', 'agent tools'],
  ['mcp', 'MCP'],
  ['server', 'server'],
])

/**
 * What the step's plugin does for you, from its own feature list: one line per feature, what it does and where it
 * lives, then the one place its summaries — how to try each — are written in full. A plugin whose folder ships no
 * `features.json` falls back to its manifest summary, and a build that serves no catalog adds nothing, so the step's own
 * hint always stands alone.
 */
const featureLines = (model: Model, step: Step, h: H) => {
  const entry = model.features[step.plugin]
  if (entry === undefined) return []
  if (entry.features.length === 0)
    return entry.description === null ? [] : [h.p.attr('data-features', step.plugin).class(styles.featureSummary).children(entry.description)]
  const shown = entry.features.slice(0, shownFeatures)
  const rest = entry.features.length - shown.length
  return [
    h.ul
      .attr('data-features', step.plugin)
      .class(styles.features)
      .children(
        ...shown.map(feature =>
          h.li
            .key(feature.id)
            .attr('data-feature', feature.id)
            .class(styles.feature)
            .children(
              h.span.class(styles.featureTitle).children(feature.title),
              ...(feature.surfaces.length === 0
                ? []
                : [
                    h.span
                      .class(styles.featureSurfaces)
                      .children(`Where it lives: ${feature.surfaces.map(surface => surfaceReads.get(surface) ?? surface).join(', ')}`),
                  ]),
            ),
        ),
      ),
    h.p
      .attr('data-features-more', step.plugin)
      .class(styles.featureMore)
      .children(`${rest === 0 ? '' : `${rest} more. `}What each one does, and how to try it: press ${commandKey()} and pick Discover`),
  ]
}

/**
 * The card runs a pending step in place — its prompts and button, or the inline Accounts view — so the step is the form
 * and the terminal command would only repeat it (`mao plugins configure models '{"accounts":…}'` was cut off there).
 * A step with no form left (done, unavailable, skipped) keeps its command: it is the only next step the card can give.
 */
const runsHere = (step: Step) => step.status === 'todo' && step.action !== null

const stepDetails = (model: Model, step: Step, h: H) => [
  h.p.class(styles.hint).children(step.hint),
  ...featureLines(model, step, h),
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
  ...(runsHere(step) || step.command === null ? [] : [h.span.class(styles.command).children(step.command)]),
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

const skipButton = (h: H, label: string) =>
  Button(h, { props: { type: 'button' }, onPress: OnboardingMessage.Dismissed() })
    .attr('id', 'onboarding-skip')
    .class(buttonClasses.ghostSm)
    .children(label)

const view = (h: H, model: Model) => {
  const report = model.report
  if (report === null || report.complete || model.dismissed) return h.section.attr('id', 'onboarding').attr('hidden', '').children()
  const steps = report.steps
  const done = steps.filter(step => step.status === 'done')
  const pending = steps.filter(step => isEssential(step) && step.status !== 'done')
  const extras = steps.filter(step => !isEssential(step) && step.status !== 'done')
  const progress = `${done.length} of ${done.length + pending.length} done`
  if (model.collapsed)
    return h.section
      .attr('id', 'onboarding')
      .attr('aria-labelledby', 'onboarding-title')
      .attr('data-onboarding-collapsed', '')
      .class(classes(styles.card, styles.collapsed, phoneTargets))
      .children(
        h.h2.attr('id', 'onboarding-title').class(styles.collapsedTitle).children('Set up maocode'),
        h.span.attr('id', 'onboarding-progress').class(classes(settingsNote, styles.collapsedProgress)).children(progress),
        Button(h, { props: { type: 'button' }, onPress: OnboardingMessage.Expanded() })
          .attr('data-onboarding-expand', '')
          .attr('aria-expanded', 'false')
          .class(buttonClasses.secondarySm)
          .children('Continue'),
        skipButton(h, 'Skip'),
      )
  return h.section
    .attr('id', 'onboarding')
    .attr('aria-labelledby', 'onboarding-title')
    .class(classes(styles.card, phoneTargets))
    .children(
      h.div.class(styles.head).children(
        h.h2.attr('id', 'onboarding-title').class(styles.title).children('Set up maocode'),
        h.div.class(styles.headActions).children(
          // The steps the card lists: the ones left to do and the done ones behind their line, not the optional extras the
          // person never saw (dogfood 2026-12-04 #8: `7 of 15 done` over two listed steps).
          h.span.attr('id', 'onboarding-progress').class(settingsNote).children(progress),
          skipButton(h, 'Skip for now'),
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
      // A build that serves no catalog is the developer's to fix (`node --run docs:build`), not a step for this person: the
      // steps read without it, so the card says nothing about it (dogfood 2026-12-04 #8).
      h.p.attr('id', 'onboarding-shortcut').class(styles.shortcut).children('Press ', h.kbd.class(Ui.kbdKey).children(commandKey()), ' to find any action'),
    )
}

export const OnboardingNoDeps = OnboardingDef.make({
  init: $ =>
    $.set({
      report: decodeProps($.props).report,
      features: {},
      answers: {},
      running: '',
      expanded: '',
      showDone: false,
      showExtras: false,
      dismissed: $.props.dismissed === true,
      collapsed: $.props.compact === true,
      error: '',
    }).run(LoadOnboarding.make()),
  update: {
    Loaded: ($, { report, features }) => $.evolve({ report, features: features ?? {}, running: '', error: '' }),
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
    Expanded: $ => $.evolve({ collapsed: false }),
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
export const Onboarding = OnboardingNoDeps.pipe(
  Component.provide([LoadOnboarding.layer.pipe(Layer.provide(FetchHttpClient.layer)), RunOnboardingAction.layer, SkipOnboardingStep.layer]),
)
