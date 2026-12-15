import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { ThreadModelRoute } from '@notrecode/agent-loop/contracts'
import { css } from '@notrecode/design/css'
import { modelsList, ReasoningEffort } from '@notrecode/models/contracts'
import { FallbackChains, modelsFallbacksGet, modelsRouteGet } from '@notrecode/models/picker-contracts'
import { AccountView, emptyCatalog, Picker, PickerAgent, PickerCatalog, type PickerRow } from '@notrecode/models/picker-rows'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { SelectField } from '@notrecode/web-plugin/select-field'
import { Button } from '@effect/ui-kit'
import { Clock, Effect, Schema } from 'effect'

/**
 * What a backlog item's Start agent runs on, asked before anything runs (owner, 2026-12-15: "I really need to know and
 * control what will run"): the model, as the composer's model picker lists it, the account that pays and the effort,
 * with the models a failure would move to. It starts on the last pick this browser started an item on, else the
 * installation's Use for new threads route; with neither, nothing is picked and Start waits for a pick.
 */

/** The storage key of the route this browser last started a backlog item on. */
const lastStartRouteKey = 'notrecode.backlog.startRoute'

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(ThreadModelRoute))
const decodeAgents = Schema.decodeUnknownEffect(Schema.Array(PickerAgent))
const decodeAccounts = Schema.decodeUnknownEffect(Schema.Array(AccountView))
const decodeEffort = Schema.decodeUnknownOption(ReasoningEffort)

const readLastRoute = (): ThreadModelRoute | null => {
  const stored = decodeStored(globalThis.localStorage?.getItem(lastStartRouteKey) ?? '')
  return stored._tag === 'Some' ? stored.value : null
}

export const StartRouteMessage = UiSchema.TaggedEnum({
  Loaded: { catalog: PickerCatalog, chains: FallbackChains, prefill: Schema.NullOr(ThreadModelRoute) },
  LoadFailed: { message: Schema.String },
  PickedModel: { key: Schema.String },
  PickedAccount: { account: Schema.String },
  PickedEffort: { effort: Schema.String },
  Confirmed: {},
  Cancelled: {},
})
type StartRouteMessage = typeof StartRouteMessage.Type

export const StartRouteEvents = UiSchema.TaggedEnum({
  /** Start on this route. */
  Chose: { route: ThreadModelRoute },
  Cancelled: {},
})

/** The catalog the composer's picker lists, the fallback chains, and the route to start from. */
export class LoadStartChoices extends Command.Service<LoadStartChoices>()('backlog-start/LoadStartChoices', {
  args: {},
  success: StartRouteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        Effect.all(
          [
            Effect.flatMap(client.invokeById('agents.list', { includeModels: true }), decodeAgents),
            client.invoke(modelsList, {}),
            Effect.flatMap(client.invokeById('accounts.list', {}), decodeAccounts).pipe(Effect.orElseSucceed((): ReadonlyArray<AccountView> => [])),
            client.invoke(modelsFallbacksGet, {}).pipe(Effect.orElseSucceed((): FallbackChains => [])),
            client.invoke(modelsRouteGet, { target: { _tag: 'Installation' } }).pipe(Effect.orElseSucceed(() => null)),
            Clock.currentTimeMillis,
          ],
          { concurrency: 'unbounded' },
        ).pipe(
          Effect.map(([agents, models, accounts, chains, installation, now]) =>
            StartRouteMessage.Loaded({
              catalog: { agents, models, accounts: accounts.map(view => Picker.account(view, now)) },
              chains,
              prefill: readLastRoute() ?? installation,
            }),
          ),
          Effect.catch(error => Effect.succeed(StartRouteMessage.LoadFailed({ message: describeError(error) }))),
        )
    }),
  )
}

/** Keeps the route a start ran on, so this browser's next Start agent begins from it. */
export const RememberStartRoute = Command.make('backlog-start/RememberStartRoute', { args: { route: ThreadModelRoute } }, ({ route }) =>
  Effect.sync(() => {
    globalThis.localStorage?.setItem(lastStartRouteKey, JSON.stringify(route))
    return Component.noop
  }),
)

const StartRouteModel = Schema.Struct({
  catalog: Schema.NullOr(PickerCatalog),
  chains: FallbackChains,
  /** The picked row's key; `''` while nothing is picked. */
  row: Schema.String,
  account: Schema.String,
  /** `''`: the provider decides. */
  effort: Schema.String,
  error: Schema.String,
})
type StartRouteModel = typeof StartRouteModel.Type

const rowsOf = (catalog: PickerCatalog | null): ReadonlyArray<PickerRow> =>
  Picker.rows({ ...(catalog ?? emptyCatalog), query: '' }).filter(row => row.available && !row.listModels)

const pickedRow = (model: StartRouteModel) => rowsOf(model.catalog).find(row => row.key === model.row)

const payersOf = (row: PickerRow | undefined) => (row?.accounts ?? []).filter(account => account.unavailable === '' || account.unavailable === 'Spent')

/** The account a row starts on: the one named when it can pay, else the usable one with the most left. */
const accountOf = (row: PickerRow, named: string) => (payersOf(row).some(account => account.id === named) ? named : (Picker.accountFor(row, named)?.id ?? ''))

/** The route the picks name, or null while no model is picked. */
export const routeOf = (model: StartRouteModel): ThreadModelRoute | null => {
  const row = pickedRow(model)
  if (row === undefined) return null
  const effort = decodeEffort(model.effort)
  return { model: Picker.runnableId(row), account: model.account === '' ? null : model.account, effort: effort._tag === 'Some' ? effort.value : null }
}

/** The models a retryable failure would move this one to, in order. */
const fallbacksOf = (chains: FallbackChains, model: string) => chains.find(chain => chain[0] === model)?.slice(1) ?? []

const effortOptions = [
  { value: '', label: 'Provider decides' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
]

const styles = {
  panel: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
  }),
  fields: css.class({ display: 'grid', gridTemplateColumns: 'auto 1fr', alignItems: 'center', gap: 1 }),
  name: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  line: css.class({ fontSize: 'sm', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1 }),
}

const StartRouteDef = Html.component({
  name: 'BacklogStartRoute',
  /** The item it starts, so two sheets keep their own ids. */
  props: Schema.Struct({ item: Schema.String }),
  model: StartRouteModel,
  message: StartRouteMessage,
  events: StartRouteEvents,
})

export const StartRouteNoDeps = StartRouteDef.make({
  init: $ => $.set({ catalog: null, chains: [], row: '', account: '', effort: '', error: '' }).run(LoadStartChoices.make()),
  update: {
    Loaded: ($, { catalog, chains, prefill }) => {
      const row = prefill === null ? undefined : rowsOf(catalog).find(each => Picker.names(each, prefill.model))
      return $.evolve({
        catalog,
        chains,
        row: row?.key ?? '',
        account: row === undefined ? '' : accountOf(row, prefill?.account ?? ''),
        effort: row === undefined ? '' : (prefill?.effort ?? ''),
        error: '',
      })
    },
    LoadFailed: ($, { message }) => $.evolve({ catalog: emptyCatalog, error: message }),
    PickedModel: ($, { key }) => {
      const row = rowsOf($.model.catalog).find(each => each.key === key)
      return row === undefined ? $ : $.evolve({ row: key, account: accountOf(row, $.model.account) })
    },
    PickedAccount: ($, { account }) => $.evolve({ account }),
    PickedEffort: ($, { effort }) => $.evolve({ effort }),
    Confirmed: $ => {
      const route = routeOf($.model)
      return route === null ? $ : $.run(RememberStartRoute.make({ route })).emit(StartRouteEvents.Chose({ route }))
    },
    Cancelled: $ => $.emit(StartRouteEvents.Cancelled()),
  },
  view: (h, model) => {
    const id = (part: string) => `backlog-start-${part}-${h.props.item}`
    const rows = rowsOf(model.catalog)
    const row = pickedRow(model)
    const route = routeOf(model)
    const payers = payersOf(row)
    const payer = payers.find(account => account.id === model.account)
    const fallbacks = route === null ? [] : fallbacksOf(model.chains, route.model)
    const runs =
      route === null
        ? 'Pick a model to start.'
        : `Runs ${route.model}${payer === undefined ? '' : ` on ${payer.name}`}${route.effort === null ? '' : ` at ${route.effort} effort`}${fallbacks.length === 0 ? '' : `, then ${fallbacks.join(' → ')}`}.`
    return h.div
      .attr('id', id('route'))
      .class(styles.panel)
      .attr('aria-label', 'Start agent on')
      .children(
        h.div.class(styles.fields).children(
          h.span.class(styles.name).children('Model'),
          SelectField(h, {
            key: 'model',
            props: {
              id: id('model'),
              label: 'Model',
              value: model.row,
              placeholder: model.catalog === null ? 'Loading…' : 'Pick a model',
              disabled: model.catalog === null,
              wide: true,
              options: rows.map(each => ({ value: each.key, label: `${each.group} · ${each.label}` })),
            },
            onEmit: { Changed: ({ value }) => StartRouteMessage.PickedModel({ key: value }) },
          }),
          ...(payers.length === 0
            ? []
            : [
                h.span.class(styles.name).children('Account'),
                SelectField(h, {
                  key: 'account',
                  props: {
                    id: id('account'),
                    label: 'Account',
                    value: model.account,
                    wide: true,
                    options: payers.map(account => ({
                      value: account.id,
                      label:
                        account.unavailable === ''
                          ? account.left === null
                            ? account.name
                            : `${account.name} · ${account.left}% left`
                          : `${account.name} · ${account.unavailable}`,
                    })),
                  },
                  onEmit: { Changed: ({ value }) => StartRouteMessage.PickedAccount({ account: value }) },
                }),
              ]),
          h.span.class(styles.name).children('Effort'),
          SelectField(h, {
            key: 'effort',
            props: { id: id('effort'), label: 'Effort', value: model.effort, wide: true, options: effortOptions },
            onEmit: { Changed: ({ value }) => StartRouteMessage.PickedEffort({ effort: value }) },
          }),
        ),
        h.p.attr('id', id('runs')).class(styles.line).children(runs),
        ...(model.error === '' ? [] : [h.p.class(classes(inlineError, styles.line)).attr('role', 'alert').children(model.error)]),
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button' }, onPress: StartRouteMessage.Cancelled() })
            .attr('id', id('cancel'))
            .class(buttonClasses.ghostSm)
            .children('Cancel'),
          Button(h, { props: { type: 'button', disabled: route === null }, onPress: StartRouteMessage.Confirmed() })
            .attr('id', id('confirm'))
            .class(buttonClasses.primarySm)
            .children('Start'),
        ),
      )
  },
})

export const StartRoute = StartRouteNoDeps.pipe(Component.provide([LoadStartChoices.layer], { local: true }))
