import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { ModelInfo, ModelLimits, ModelRecommendation, modelsLimits, modelsList, modelsRecommend } from '@maocode/models/contracts'
import { Effect, Schema } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote, settingsPanel } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { IslandEvents } from '../../effect-ui/island.ts'
import { describeError } from '../../errors.ts'
import { KernelClient } from '../../kernel-client.ts'
import { buttonClasses } from '../../ui/button-classes.ts'

/**
 * The Models section (`plans/ui-parity.md` §4.10, `plans/work/ui-parity.md` W4): `models.recommend` names the model a
 * turn would use and why, `models.list` names every model an installed provider offers with its price, whether an
 * account pays for it and the context window the catalog knows, and `models.limits` answers one model from the
 * catalog. Read-first on purpose: the section writes nothing, so a wrong pick is never one click away, and the model a
 * thread runs on stays a person's decision (`mao config set agent-loop.defaultModel <id>`). An Effect UI island
 * (`effect-ui/island.ts`) opened as a Settings tab.
 */

export const ModelsMessage = UiSchema.TaggedEnum({
  Loaded: { models: Schema.Array(ModelInfo) },
  LoadedRecommend: { recommendation: ModelRecommendation },
  LoadedLimits: { model: Schema.String, limits: Schema.NullOr(ModelLimits) },
  ClickedReload: {},
  ClickedRecommend: {},
  ClickedLimits: { model: Schema.String },
  Failed: { message: Schema.String },
})

/** `models.list`: every model the installed providers offer, with price, availability and the catalog's context window. */
export class LoadModels extends Command.Service<LoadModels>()('models-island/LoadModels', {
  args: {},
  success: ModelsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(modelsList, {}).pipe(
          Effect.match({
            onSuccess: models => ModelsMessage.Loaded({ models }),
            onFailure: error => ModelsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `models.recommend`: the cheapest model an account pays for, else the fallback, with the reason and whether a turn can answer. */
export class LoadRecommend extends Command.Service<LoadRecommend>()('models-island/LoadRecommend', {
  args: {},
  success: ModelsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(modelsRecommend, {}).pipe(
          Effect.match({
            onSuccess: recommendation => ModelsMessage.LoadedRecommend({ recommendation }),
            onFailure: error => ModelsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `models.limits`: one model's context window and maximum output as the catalog knows them; `null` when it does not. */
export class LoadLimits extends Command.Service<LoadLimits>()('models-island/LoadLimits', {
  args: { model: Schema.String },
  success: ModelsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ model }: { readonly model: string }) =>
        client.invoke(modelsLimits, { model }).pipe(
          Effect.match({
            onSuccess: limits => ModelsMessage.LoadedLimits({ model, limits }),
            onFailure: error => ModelsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  recommend: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
  }),
  recommended: css.class({ margin: 0, fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  reason: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  heading: css.class({ margin: 0, fontWeight: 'medium', fontSize: 'md' }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: 1.5, justifyContent: 'space-between' }),
  id: css.class({ fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  badges: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  badge: css.class({
    paddingBlock: 0,
    $raw: { paddingInline: '7px' },
    borderRadius: 'full',
    backgroundColor: 'accent-subtle',
    color: 'accent-ink',
    fontSize: '2xs',
    fontWeight: 'medium',
  }),
  limits: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  loading: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
}

const ModelsModel = Schema.Struct({
  models: Schema.Array(ModelInfo),
  /** The recommendation the last read answered; `null` until `models.recommend` answers. */
  recommendation: Schema.NullOr(ModelRecommendation),
  /** The one model whose limits were asked for, and the catalog's answer; `null` before the first ask. */
  limits: Schema.NullOr(Schema.Struct({ model: Schema.String, limits: Schema.NullOr(ModelLimits) })),
  /** The first `models.list` has not answered: the list is unknown, so the view says it is reading, not that it is empty. */
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.String,
})

type ModelsModel = typeof ModelsModel.Type
type ModelRow = typeof ModelInfo.Type

const ModelsDef = Html.component({ name: 'Models', model: ModelsModel, message: ModelsMessage, events: IslandEvents })

/** Micro-dollars per million tokens in the unit people read (`$3.00`), never a raw count. */
const perMillion = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`

const priceText = (row: ModelRow): string =>
  row.price === null ? 'price unknown' : `${perMillion(row.price.inputPerMillion)}/M in · ${perMillion(row.price.outputPerMillion)}/M out`

const limitsText = (limits: ModelLimits): string =>
  `${limits.contextWindow} tokens in · ${limits.maxOutputTokens === null ? 'no output limit listed' : `${limits.maxOutputTokens} tokens out`}`

/** One model: its id and provider, whether an account pays for it, its price, and the catalog's limits on request. */
const modelRow = ModelsDef.fragment((h, model: ModelsModel, row: ModelRow) =>
  h.li
    .key(row.id)
    .class(styles.row)
    .attr('data-model', row.id)
    .attr('data-model-available', String(row.available))
    .children(
      h.div
        .class(styles.head)
        .children(h.span.class(styles.id).children(row.id), h.span.class(styles.facts).children(`${row.provider} · ${row.available ? 'ready' : 'no account'}`)),
      h.div
        .class(styles.badges)
        .children(
          h.span.attr('data-model-price', '').class(styles.facts).children(priceText(row)),
          row.vision === true ? h.span.attr('data-model-vision', '').class(styles.badge).children('vision') : [],
          row.contextWindow === undefined ? [] : h.span.class(styles.facts).children(`${row.contextWindow} tokens`),
        ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ModelsMessage.ClickedLimits({ model: row.id }) })
          .attr('data-model-action', 'limits')
          .class(buttonClasses.secondarySm)
          .children('Check limits'),
      ),
      model.limits === null || model.limits.model !== row.id
        ? []
        : h.p
            .attr('data-model-limits', row.id)
            .class(styles.limits)
            .children(model.limits.limits === null ? 'The model catalog does not know this model.' : limitsText(model.limits.limits)),
    ),
)

/** What a turn would run on now, why, and whether anything can answer at all. */
const recommendView = ModelsDef.fragment((h, recommendation: ModelRecommendation) =>
  h.div
    .attr('data-models-recommend', recommendation.recommended)
    .class(styles.recommend)
    .children(
      h.p
        .class(styles.recommended)
        .children(
          recommendation.fallback
            ? `Recommended: ${recommendation.recommended} — a fallback: it answers without a provider.`
            : `Recommended: ${recommendation.recommended}`,
        ),
      h.p.class(styles.reason).children(recommendation.reason),
      recommendation.usable ? [] : h.p.attr('data-models-unusable', '').class(styles.reason).children('Nothing can answer a turn yet.'),
    ),
)

/**
 * The rows, or the state that stands in for them: a read in flight, a failed read, and an empty list are three states,
 * and only the last one claims there is nothing.
 */
const listView = ModelsDef.fragment((h, model: ModelsModel) => {
  if (model.models.length > 0)
    return h.ul
      .attr('data-model-list', '')
      .class(styles.list)
      .children(...model.models.map(row => modelRow(h, model, row)))
  if (model.error !== '') return []
  if (model.loading) return h.p.attr('data-models-loading', '').attr('role', 'status').class(styles.loading).children('Reading the models…')
  return h.p.attr('data-models-empty', '').class(settingsNote).children('No model offered yet: connect an account in Settings › Accounts, or run `mao setup`.')
})

export const ModelsNoDeps = ModelsDef.make({
  init: $ => $.set({ models: [], recommendation: null, limits: null, loading: true, busy: false, error: '' }).run(LoadModels.make(), LoadRecommend.make()),
  update: {
    Loaded: ($, { models }) => $.evolve({ models, loading: false, busy: false, error: '' }),
    LoadedRecommend: ($, { recommendation }) => $.evolve({ recommendation, busy: false, error: '' }),
    LoadedLimits: ($, { model, limits }) => $.evolve({ limits: { model, limits }, busy: false, error: '' }),
    ClickedReload: $ => $.evolve({ busy: true, loading: true, error: '' }).run(LoadModels.make()),
    // A read again, never a write: the recommendation is what a setup would use, not a choice this section makes.
    ClickedRecommend: $ => $.evolve({ busy: true, error: '' }).run(LoadRecommend.make()),
    ClickedLimits: ($, { model }) => $.evolve({ busy: true, limits: null, error: '' }).run(LoadLimits.make({ model })),
    Failed: ($, { message }) => $.evolve({ busy: false, loading: false, error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'models-panel')
      .attr('aria-busy', String(model.busy))
      .class(classes(settingsPanel, phoneTargets))
      .children(
        model.error === '' ? h.p.attr('id', 'models-error') : h.p.attr('id', 'models-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.recommendation === null ? [] : recommendView(h, model.recommendation),
        h.p.class(styles.heading).children('Models an installed provider offers'),
        listView(h, model),
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ModelsMessage.ClickedReload() })
            .attr('data-action', 'reload')
            .class(buttonClasses.secondarySm)
            .children('Read again'),
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ModelsMessage.ClickedRecommend() })
            .attr('data-action', 'recommend')
            .class(buttonClasses.secondarySm)
            .children('Recommend again'),
        ),
        h.p
          .attr('data-models-hint', '')
          .class(settingsNote)
          .children('This section only reads: set the model a thread runs on with `mao config set agent-loop.defaultModel <provider/model>`.'),
      ),
})

/** The island module (`effect-ui/islands.ts` `load`): the section with its three read Commands and the one upward event. */
export const component = ModelsNoDeps.pipe(Component.provide([LoadModels.layer, LoadRecommend.layer, LoadLimits.layer]))

export const events = IslandEvents
