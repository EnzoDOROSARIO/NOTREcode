import { Command, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { ModelProvider, modelsProviders } from '@maocode/models/providers-contracts'
import { IslandEvents, IslandParams } from '@maocode/web-plugin'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { KernelClient } from '@maocode/web-plugin/client'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import {
  AccountKind,
  accountsAdd,
  accountsDisable,
  accountsEnable,
  accountsList,
  accountsQuota,
  accountsRemove,
  accountsStatus,
  AccountView,
} from '../contracts.ts'
import {
  AccountModelSettings,
  AccountModelSettingsChange,
  accountsClearRefusal,
  accountsModelSettings,
  accountsModelSettingsUpdate,
  accountsMove,
  accountsRecovery,
  accountsUpdate,
  RecoveryEntry,
} from '../panel-contracts.ts'

/**
 * The AI accounts panel's state and Commands: every press is one of the `accounts.*` operations (or `models.providers`
 * for the built-in providers), so the panel shows what the CLI and an agent see. Ported from `@dshfiles/ai-accounts`
 * 0.1.0 (MIT): `use-accounts-panel-state.ts`, `account-page-model.ts`.
 */

const Tab = Schema.Literals(['models', 'settings', 'usage'])
type Tab = typeof Tab.Type

/** The ⋯ menu open now: whose (`account:<id>`, `header`, `model:<id>`, `bulk`, `list`) and where it was pressed. */
const OpenMenu = Schema.Struct({ target: Schema.String, x: Schema.Number, y: Schema.Number })

export const PanelModel = Schema.Struct({
  accounts: Schema.Array(AccountView),
  providers: Schema.Array(ModelProvider),
  recovery: Schema.Array(RecoveryEntry),
  loaded: Schema.Boolean,
  /** `account:<id>`, `provider:<id>`, or empty before the first read. */
  selected: Schema.String,
  /** A narrow pane draws the list or the detail; this says which. */
  showDetail: Schema.Boolean,
  query: Schema.String,
  tab: Tab,
  settings: Schema.NullOr(AccountModelSettings),
  modelQuery: Schema.String,
  expanded: Schema.Boolean,
  addingModel: Schema.Boolean,
  customModel: Schema.String,
  addingAccount: Schema.Boolean,
  renaming: Schema.Boolean,
  nameDraft: Schema.String,
  recoveryOpen: Schema.Boolean,
  menu: Schema.NullOr(OpenMenu),
  busy: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
})
export type PanelModel = typeof PanelModel.Type

export const PanelMessage = UiSchema.TaggedEnum({
  Loaded: { accounts: Schema.Array(AccountView), providers: Schema.Array(ModelProvider), recovery: Schema.Array(RecoveryEntry), focus: Schema.String },
  LoadedSettings: { settings: AccountModelSettings },
  Changed: { notice: Schema.String },
  Failed: { message: Schema.String },
  Selected: { target: Schema.String },
  PressedBack: {},
  TypedQuery: { value: Schema.String },
  TypedModelQuery: { value: Schema.String },
  PickedTab: { tab: Tab },
  OpenedMenu: { target: Schema.String, x: Schema.Number, y: Schema.Number },
  ClosedMenu: {},
  PickedMenu: { value: Schema.String },
  ToggledShown: { account: Schema.String, enabled: Schema.Boolean },
  ToggledExtraUsage: { account: Schema.String, enabled: Schema.Boolean },
  PickedMode: { value: Schema.String },
  PickedDefaultEffort: { value: Schema.String },
  PickedEffort: { model: Schema.String, value: Schema.String },
  PickedWindow: { model: Schema.String, value: Schema.String },
  ToggledModel: { model: Schema.String, shown: Schema.Boolean },
  ToggledFavorite: { model: Schema.String, favorite: Schema.Boolean },
  ToggledFold: {},
  ToggledAddingModel: {},
  TypedCustomModel: { value: Schema.String },
  SubmittedCustomModel: {},
  TypedName: { value: Schema.String },
  SubmittedName: {},
  CancelledName: {},
  ToggledRecovery: {},
  PressedLiftHold: { account: Schema.String },
  PressedCheck: { account: Schema.String },
  ToggledAddingAccount: {},
  PressedAddKind: { kind: AccountKind },
  PressedMove: { account: Schema.String, direction: Schema.Literals(['earlier', 'later']) },
})
export type PanelMessage = typeof PanelMessage.Type

/** The panel's component definition: its view fragments (`panel-detail.ts`, `panel-models.ts`) draw with its helper. */
export const PanelDef = Html.component({ name: 'AiAccountsPanel', model: PanelModel, message: PanelMessage, events: IslandEvents })

const failed = (error: unknown) => Effect.succeed(PanelMessage.Failed({ message: describeError(error) }))

/** The accounts, the built-in providers and what routing skips; `focus` is the account the panel was opened on. */
export class LoadAccounts extends Command.Service<LoadAccounts>()('ai-accounts-panel/LoadAccounts', {
  args: {},
  success: PanelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const focus = (yield* IslandParams).account ?? ''
      return () =>
        Effect.all({
          accounts: client.invoke(accountsList, {}),
          // An installation without the models plugin lists no built-in provider; the accounts still draw.
          providers: client.invoke(modelsProviders, {}).pipe(Effect.orElseSucceed(() => [])),
          recovery: client.invoke(accountsRecovery, {}).pipe(Effect.orElseSucceed(() => [])),
        }).pipe(
          Effect.map(read => PanelMessage.Loaded({ ...read, focus })),
          Effect.catch(failed),
        )
    }),
  )
}

/** One account's models with its own settings (`accounts.modelSettings`). */
export class LoadSettings extends Command.Service<LoadSettings>()('ai-accounts-panel/LoadSettings', {
  args: { account: Schema.String },
  success: PanelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ account }: { readonly account: string }) =>
        client.invoke(accountsModelSettings, { account }).pipe(
          Effect.map(settings => PanelMessage.LoadedSettings({ settings })),
          Effect.catch(failed),
        )
    }),
  )
}

/** One change to the account's models; the answer is the whole table again, so the panel never guesses. */
export class ChangeSettings extends Command.Service<ChangeSettings>()('ai-accounts-panel/ChangeSettings', {
  args: { change: AccountModelSettingsChange },
  success: PanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ change }: { readonly change: AccountModelSettingsChange }) =>
        client.invoke(accountsModelSettingsUpdate, change).pipe(
          Effect.map(settings => PanelMessage.LoadedSettings({ settings })),
          Effect.catch(failed),
        )
    }),
  )
}

/** The account writes a press asks for: each one operation, then the list reads again. */
const AccountWrite = Schema.Union([
  Schema.TaggedStruct('Enable', { account: Schema.String, enabled: Schema.Boolean }),
  Schema.TaggedStruct('Rename', { account: Schema.String, displayName: Schema.String }),
  Schema.TaggedStruct('ExtraUsage', { account: Schema.String, enabled: Schema.Boolean }),
  Schema.TaggedStruct('Move', { account: Schema.String, direction: Schema.Literals(['earlier', 'later']) }),
  Schema.TaggedStruct('Check', { account: Schema.String }),
  Schema.TaggedStruct('LiftHold', { account: Schema.String }),
  Schema.TaggedStruct('Add', { kind: AccountKind }),
])
type AccountWrite = typeof AccountWrite.Type

export class WriteAccount extends Command.Service<WriteAccount>()('ai-accounts-panel/WriteAccount', {
  args: { write: AccountWrite },
  success: PanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const run = (write: AccountWrite): Effect.Effect<string, unknown> => {
        switch (write._tag) {
          case 'Enable':
            return Effect.as(
              client.invoke(write.enabled ? accountsEnable : accountsDisable, { account: write.account }),
              write.enabled ? 'Shown again: routing and the model picker offer it.' : 'Hidden: routing and the model picker skip it.',
            )
          case 'Rename':
            return Effect.as(client.invoke(accountsUpdate, { account: write.account, displayName: write.displayName }), `Renamed to ${write.displayName}.`)
          case 'ExtraUsage':
            return Effect.as(
              client.invoke(accountsUpdate, { account: write.account, allowExtraUsage: write.enabled }),
              write.enabled ? 'Spent plan windows draw paid extra usage.' : 'Spent plan windows stop this account instead of drawing overage.',
            )
          case 'Move':
            return Effect.as(client.invoke(accountsMove, { account: write.account, direction: write.direction }), '')
          case 'Check':
            return Effect.gen(function* () {
              yield* client.invoke(accountsStatus, { account: write.account })
              yield* client.invoke(accountsQuota, { account: write.account })
              return 'Checked just now.'
            })
          case 'LiftHold':
            return Effect.as(client.invoke(accountsClearRefusal, { account: write.account }), 'Hold lifted: routing may try this account again.')
          case 'Add':
            return Effect.map(
              client.invoke(accountsAdd, { kind: write.kind }),
              account => `Added ${account.displayName}: sign it in with \`mao accounts login --account ${account.id}\`.`,
            )
        }
      }
      return ({ write }: { readonly write: AccountWrite }) =>
        run(write).pipe(
          Effect.map(notice => PanelMessage.Changed({ notice })),
          Effect.catch(failed),
        )
    }),
  )
}

/** Remove profile asks the person first; only a yes invokes `accounts.remove`. */
export class RemoveAccount extends Command.Service<RemoveAccount>()('ai-accounts-panel/RemoveAccount', {
  args: { account: Schema.String, name: Schema.String },
  success: PanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const dialogs = yield* PageDialog
      return ({ account, name }: { readonly account: string; readonly name: string }) =>
        askPerson<PanelMessage | 'yes'>(dialogs, {
          plugin: 'ai-accounts',
          title: `Remove ${name}?`,
          body: 'The route leaves the model picker. Credentials stay on disk.',
          confirmLabel: 'Remove profile',
          tone: 'danger',
          yes: 'yes',
          no: PanelMessage.Changed({ notice: '' }),
          busy: message => PanelMessage.Failed({ message }),
        }).pipe(
          Effect.flatMap(answer =>
            answer === 'yes'
              ? client
                  .invoke(accountsRemove, { account, confirm: true })
                  .pipe(Effect.as(PanelMessage.Changed({ notice: `${name} removed.` })), Effect.catch(failed))
              : Effect.succeed(answer),
          ),
        )
    }),
  )
}

export const panelLayers = [LoadAccounts.layer, LoadSettings.layer, ChangeSettings.layer, WriteAccount.layer] as const
