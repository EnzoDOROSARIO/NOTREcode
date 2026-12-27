import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { AccountView } from '@notrecode/ai-accounts/contracts'
import { PickerPick, pickerPickOf, routeOfPickerPick } from '@notrecode/models/picker-contracts'
import {
  chevronDown,
  FallbackList,
  FallbackMenu,
  FallbackRowButtons,
  fallbackGroups,
  modelMark,
  routeValue,
  type FallbackOffer,
  type FallbackRowView,
} from '@notrecode/web-plugin/fallback-list'
import { ModelPicker } from '@notrecode/models/ui/picker'
import { IslandEvents, IslandParams, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, phoneTargets } from '@notrecode/web-plugin/design'
import { Effect, Option, Schema } from 'effect'
import { TitleModelRoute, titleRoutesOf } from '../config.ts'

const TitleModelParams = Schema.Struct({
  id: Schema.String,
  setting: Schema.String,
  label: Schema.String,
  /** The models that may name a thread, in order: the first, then its fallbacks. */
  routes: Schema.Array(TitleModelRoute),
})
type TitleModelParams = typeof TitleModelParams.Type

/** What the field was saved as before it held a list: one route, or the `provider/model` string of an older version. */
const SavedValue = Schema.NullOr(Schema.Union([Schema.Array(TitleModelRoute), TitleModelRoute, Schema.NonEmptyString]))

const decodeSaved = (text: string) => Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(SavedValue))(text))

const readParams = (values: Readonly<Record<string, string>>): TitleModelParams => ({
  id: values['id'] ?? '',
  setting: values['setting'] ?? '',
  label: values['label'] ?? '',
  routes: titleRoutesOf(decodeSaved(values['value'] ?? 'null')),
})

const Offer = Schema.Struct({ value: Schema.String, model: Schema.String, account: Schema.String })
const ModelOffers = Schema.Array(Schema.Struct({ id: Schema.String, provider: Schema.String }))
const AccountViews = Schema.Array(AccountView)
/** The accounts the fallback menu offers models under: their name and the provider that pays. */
const PayerList = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, provider: Schema.String }))

export const TitleModelMessage = UiSchema.TaggedEnum({
  ParamsRead: { params: TitleModelParams },
  AccountsRead: { payers: Schema.NullOr(PayerList) },
  ModelsRead: { models: ModelOffers },
  /** A model picked in the add menu: it becomes the next row. */
  Added: { pick: Offer },
  /** A model picked inside a row's own picker: it keeps that row's place and whether it may run. */
  Picked: { index: Schema.Number, pick: PickerPick },
  ToggledRow: { index: Schema.Number },
  Moved: { index: Schema.Number, delta: Schema.Number },
  Toggled: { index: Schema.Number },
  Removed: { index: Schema.Number },
  TypedQuery: { value: Schema.String },
  ToggledMenu: { open: Schema.Boolean },
  /** Anything else the picker asks of the page (a Settings section it opens). */
  PickerAsked: { event: IslandEvents },
})

/** Reads the field's params (`IslandParams`) once, as the control mounts. */
export class LoadTitleModelParams extends Command.Service<LoadTitleModelParams>()('title-model/LoadTitleModelParams', {
  args: {},
  success: TitleModelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const values = Option.getOrElse(yield* Effect.serviceOption(IslandParams), (): Readonly<Record<string, string>> => ({}))
      const params = readParams(values)

      return () => Effect.succeed(TitleModelMessage.ParamsRead({ params }))
    }),
  )
}

/** Reads the accounts' names, so a chosen account shows its name; a failed read leaves the account id standing. */
export class LoadTitleAccounts extends Command.Service<LoadTitleAccounts>()('title-model/LoadTitleAccounts', {
  args: {},
  success: TitleModelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invokeById('accounts.list', {}, { readOnly: true }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(AccountViews)),
          Effect.map(views =>
            TitleModelMessage.AccountsRead({
              payers: views.flatMap(view =>
                view.account.provider === null ? [] : [{ id: view.account.id, name: view.account.displayName, provider: view.account.provider }],
              ),
            }),
          ),
          Effect.catch(() => Effect.succeed(TitleModelMessage.AccountsRead({ payers: null }))),
        )
    }),
  )
}

/** Reads the models an account pays for, so a fallback can be added without leaving the field. */
export class LoadTitleModels extends Command.Service<LoadTitleModels>()('title-model/LoadTitleModels', {
  args: {},
  success: TitleModelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invokeById('models.list', {}, { readOnly: true }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(ModelOffers)),
          Effect.map(models => TitleModelMessage.ModelsRead({ models })),
          Effect.catch(() => Effect.succeed(TitleModelMessage.ModelsRead({ models: [] }))),
        )
    }),
  )
}

const styles = {
  root: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5, minWidth: 0, width: '100%' }),
  missing: css.class({
    margin: 0,
    maxWidth: '72ch',
    color: 'warning-ink',
    fontSize: 'xs',
    lineHeight: 'normal',
    overflowWrap: 'anywhere',
  }),
}

const TitleModelModel = Schema.Struct({
  params: Schema.NullOr(TitleModelParams),
  accounts: Schema.NullOr(PayerList),
  models: ModelOffers,
  open: Schema.NullOr(Schema.Number),
  query: Schema.String,
  menu: Schema.Boolean,
})
type TitleModelModel = typeof TitleModelModel.Type

const TitleModelDef = Html.component({
  name: 'TitleModelControl',
  model: TitleModelModel,
  message: TitleModelMessage,
  events: IslandEvents,
})

export const TitleModelControlNoDeps = TitleModelDef.make({
  init: $ =>
    $.set({ params: null, accounts: null, models: [], open: null, query: '', menu: false }).run(
      LoadTitleModelParams.make({}),
      LoadTitleAccounts.make({}),
      LoadTitleModels.make({}),
    ),
  update: {
    ParamsRead: ($, { params }) => $.evolve({ params }),
    AccountsRead: ($, { payers }) => $.evolve({ accounts: payers }),
    ModelsRead: ($, { models }) => $.evolve({ models }),
    Added: ($, { pick }) => {
      const params = $.model.params
      if (params === null) return $.evolve({})
      const routes = [...params.routes, { model: pick.model, account: pick.account === '' ? null : pick.account, effort: null }]
      return $.evolve({ params: { ...params, routes }, menu: false, query: '' }).emit(IslandEvents.SettingChanged({ value: routes }))
    },
    Picked: ($, { index, pick }) => {
      const params = $.model.params
      if (params === null) return $.evolve({})
      const route = routeOfPickerPick(pick)
      if (route === undefined) return $.evolve({})
      const kept = params.routes[index]
      const routes = params.routes.map((each, at) => (at === index ? { ...route, ...(kept?.enabled === false ? { enabled: false } : {}) } : each))
      return $.evolve({ params: { ...params, routes } }).emit(IslandEvents.SettingChanged({ value: routes }))
    },
    ToggledRow: ($, { index }) => $.evolve({ open: $.model.open === index ? null : index, menu: false }),
    Moved: ($, { index, delta }) => {
      const params = $.model.params
      if (params === null) return $.evolve({})
      const to = index + delta
      const here = params.routes[index]
      const there = params.routes[to]
      if (here === undefined || there === undefined) return $.evolve({})
      const routes = params.routes.map((each, at) => (at === index ? there : at === to ? here : each))
      return $.evolve({ params: { ...params, routes }, open: to }).emit(IslandEvents.SettingChanged({ value: routes }))
    },
    Toggled: ($, { index }) => {
      const params = $.model.params
      if (params === null) return $.evolve({})
      const routes = params.routes.map((each, at) => (at === index ? { ...each, enabled: each.enabled === false } : each))
      return $.evolve({ params: { ...params, routes } }).emit(IslandEvents.SettingChanged({ value: routes }))
    },
    Removed: ($, { index }) => {
      const params = $.model.params
      if (params === null) return $.evolve({})
      const routes = params.routes.filter((_, at) => at !== index)
      return $.evolve({ params: { ...params, routes }, open: null }).emit(IslandEvents.SettingChanged({ value: routes }))
    },
    TypedQuery: ($, { value }) => $.evolve({ query: value }),
    ToggledMenu: ($, { open }) => $.evolve({ menu: open }),
    PickerAsked: ($, { event }) => $.emit(event),
  },
  view: (h, model) => {
    const params = model.params
    if (params === null) return h.span
    const routes = params.routes
    const named = (account: string | null) => (account === null ? 'Any account' : (model.accounts?.find(each => each.id === account)?.name ?? account))
    const missing = routes.filter(route => route.account !== null && model.accounts !== null && !model.accounts.some(each => each.id === route.account))
    const control = params.id === '' ? params.setting : params.id
    const rows: ReadonlyArray<FallbackRowView> = routes.map(route => ({
      model: route.model,
      enabled: route.enabled !== false,
      payer: named(route.account),
      runner: '',
      state: null,
    }))
    const add = FallbackMenu(h, {
      id: `${control}-add`,
      open: model.menu,
      query: model.query,
      groups: fallbackGroups({
        models: model.models ?? [],
        accounts: model.accounts ?? [],
        routed: routes.map(route => routeValue(route.account ?? '', route.model)),
        query: model.query,
      }),
      value: null,
      trigger: [routes.length === 0 ? 'Pick a model' : 'Add a fallback'],
      actionName: routes.length === 0 ? 'pick-model' : 'add-fallback',
      attributes: {
        action: 'data-title-model-add',
        popup: 'data-title-model-add-menu',
        search: 'data-title-model-add-search',
        group: 'data-title-model-add-group',
        option: 'data-title-model-add-option',
        empty: 'data-title-model-add-empty',
      },
      onPick: row => TitleModelMessage.Added({ pick: row }),
      onQuery: value => TitleModelMessage.TypedQuery({ value }),
      onOpen: open => TitleModelMessage.ToggledMenu({ open }),
    })

    return h.div
      .attr('data-title-model-control', params.setting)
      .attr('data-title-model-state', routes.length === 0 ? 'none' : 'set')
      .attr('data-title-model-routes', JSON.stringify(routes))
      .class(classes(styles.root, phoneTargets))
      .children(
        routes.length === 0
          ? []
          : FallbackList(h, {
              attributes: {
                list: 'data-title-model-list',
                row: 'data-title-model-row',
                toggle: 'data-title-model-toggle',
                model: 'data-title-model-row-model',
                enabled: 'data-title-model-row-enabled',
                name: 'data-title-model-row-name',
                state: 'data-title-model-row-state',
                payer: 'data-title-model-row-payer',
              },
              rows,
              open: model.open,
              onToggleRow: index => TitleModelMessage.ToggledRow({ index }),
              panel: index => {
                const route = routes[index]
                if (route === undefined) return []
                return [
                  ModelPicker(h, {
                    key: `title-model-picker-${control}-${String(index)}`,
                    props: {
                      target: {
                        anchor: `title-model-${control}-${String(index)}`,
                        agent: '',
                        model: route.model,
                        effort: route.effort ?? '',
                        account: route.account ?? '',
                        accountName: named(route.account),
                      },
                      fullRoute: true,
                      setting: true,
                    },
                    onEmit: event => {
                      const pick = pickerPickOf(event)
                      return pick === undefined ? TitleModelMessage.PickerAsked({ event }) : TitleModelMessage.Picked({ index, pick })
                    },
                  }),
                  ...FallbackRowButtons(h, {
                    moveUp: TitleModelMessage.Moved({ index, delta: -1 }),
                    moveDown: TitleModelMessage.Moved({ index, delta: 1 }),
                    canMoveUp: index > 0,
                    canMoveDown: index < routes.length - 1,
                    enabled: route.enabled !== false,
                    toggleEnabled: TitleModelMessage.Toggled({ index }),
                    remove: TitleModelMessage.Removed({ index }),
                    attributes: { switch: 'data-title-model-row-switch', remove: 'data-title-model-row-remove' },
                  }),
                ]
              },
              panelId: index => `title-model-panel-${control}-${String(index)}`,
              mark: modelMark,
              chevron: chevronDown,
            }),
        add,
        ...missing.map(route =>
          h.p
            .class(styles.missing)
            .attr('data-title-model-account-missing', route.account ?? '')
            .attr('role', 'status')
            .children(`Account ${route.account ?? ''} is no longer connected: pick another account or model.`),
        ),
      )
  },
})

/** The params reader belongs to one drawn field (`local`: per instance, with that field's `IslandParams`). */
export const TitleModelControl = TitleModelControlNoDeps.pipe(
  Component.provide([LoadTitleModelParams.layer], { local: true }),
  Component.provide([LoadTitleAccounts.layer]),
  Component.provide([LoadTitleModels.layer]),
)

export default { component: TitleModelControl, events: IslandEvents } satisfies IslandModule
