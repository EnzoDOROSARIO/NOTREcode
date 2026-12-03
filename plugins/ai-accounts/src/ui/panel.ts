import { Component } from '@effect/ui'
import { Menu } from '@effect/ui-kit'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { inlineError } from '@maocode/web-plugin/design'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { headerChip } from '@maocode/web-plugin/header-chip'
import { Layer } from 'effect'
import type { AccountKind, AccountView } from '../contracts.ts'
import type { AccountModelSettingsChange } from '../panel-contracts.ts'
import { AccountDetail } from './panel-detail.ts'
import { modelsTab } from './panel-models.ts'
import { ChangeSettings, LoadAccounts, LoadSettings, PanelDef, PanelMessage, type PanelModel, panelLayers, RemoveAccount, WriteAccount } from './panel-state.ts'
import { panelGlyphs, panelStyles as styles } from './panel-styles.ts'
import { AccountParts } from './parts.ts'

/**
 * DSH's AI accounts page as a panel (owner round 7, r7-img3 / r7-img8), ported from `@dshfiles/ai-accounts` 0.1.0 (MIT,
 * `accounts-panel.tsx`, `account-rail.tsx`, `account-detail.tsx`): "AI accounts N" with Add account; the accounts and
 * built-in providers on the left with search and ⋯; the selected one's header and its Models / Settings / Usage tabs on
 * the right. Opened with `account` (the thread header's route chip does), it starts on that account. Each panel keeps
 * its own selection, search, tab and fold (writing plugins rule 7); a narrow pane shows the list, then the detail.
 */

const accountOf = (target: string) => (target.startsWith('account:') ? target.slice('account:'.length) : '')

const addableKinds: ReadonlyArray<AccountKind> = ['claude', 'codex', 'opencode', 'copilot', 'vibe']

const initial: PanelModel = {
  accounts: [],
  providers: [],
  recovery: [],
  loaded: false,
  selected: '',
  showDetail: false,
  query: '',
  tab: 'models',
  settings: null,
  modelQuery: '',
  expanded: false,
  addingModel: false,
  customModel: '',
  addingAccount: false,
  renaming: false,
  nameDraft: '',
  recoveryOpen: false,
  menu: null,
  busy: false,
  notice: '',
  error: '',
}

/** The fresh detail state a new selection starts with: the Models tab, no search, folded. */
const selection = (target: string, showDetail: boolean) => ({
  selected: target,
  showDetail,
  tab: 'models' as const,
  modelQuery: '',
  expanded: false,
  addingModel: false,
  customModel: '',
  renaming: false,
  recoveryOpen: false,
})

const menuEntries = (model: PanelModel): ReadonlyArray<{ readonly value: string; readonly label: string; readonly disabled?: boolean }> => {
  const target = model.menu?.target ?? ''
  if (target === 'list')
    return [
      { value: 'refresh', label: 'Refresh accounts' },
      { value: 'add', label: 'Add account' },
    ]
  if (target === 'bulk') {
    const allHidden = (model.settings?.models ?? []).every(row => !row.shown)
    return [{ value: allHidden ? 'show-all' : 'hide-all', label: allHidden ? 'Enable all' : 'Disable all' }]
  }
  if (target.startsWith('model:')) {
    const id = target.slice('model:'.length)
    const rows = model.settings?.models ?? []
    const at = rows.findIndex(row => row.id === id)
    return [
      { value: 'up', label: 'Move up', disabled: at <= 0 },
      { value: 'down', label: 'Move down', disabled: at === -1 || at >= rows.length - 1 },
      ...(rows[at]?.custom === true ? [{ value: 'remove-model', label: 'Remove additional model' }] : []),
    ]
  }
  const account = target === 'header' ? accountOf(model.selected) : accountOf(target)
  const peers = model.accounts.filter(view => view.account.kind === model.accounts.find(each => each.account.id === account)?.account.kind)
  const at = peers.findIndex(view => view.account.id === account)
  return [
    { value: 'rename', label: 'Rename account' },
    { value: 'check', label: 'Check again' },
    ...(target === 'header'
      ? [{ value: 'catalog', label: 'Refresh model catalog' }]
      : [
          { value: 'earlier', label: 'Move earlier', disabled: at <= 0 },
          { value: 'later', label: 'Move later', disabled: at === -1 || at >= peers.length - 1 },
        ]),
    { value: 'remove', label: 'Remove profile…' },
  ]
}

const matches = (view: AccountView, query: string) => {
  const words = query.trim().toLowerCase()
  if (words === '') return true
  const account = view.account
  return [account.displayName, account.id, AccountParts.kindLabels[account.kind], account.provider ?? ''].some(text => text.toLowerCase().includes(words))
}

export const AiAccountsPanelNoDeps = PanelDef.make({
  init: $ => $.set(initial).run(LoadAccounts.make()),
  update: {
    Loaded: ($, { accounts, providers, recovery, focus }) => {
      const next = $.evolve({ accounts, providers, recovery, loaded: true, busy: false })
      const current = $.model.selected
      const stillThere =
        current !== '' && (accounts.some(view => `account:${view.account.id}` === current) || providers.some(provider => `provider:${provider.id}` === current))
      if (stillThere) return accountOf(current) === '' ? next : next.run(LoadSettings.make({ account: accountOf(current) }))
      const focused = current === '' ? accounts.find(view => view.account.id === focus) : undefined
      const first = focused ?? accounts[0]
      if (first !== undefined)
        return next.evolve(selection(`account:${first.account.id}`, focused !== undefined)).run(LoadSettings.make({ account: first.account.id }))
      const provider = providers[0]
      return next.evolve(selection(provider === undefined ? '' : `provider:${provider.id}`, false))
    },
    LoadedSettings: ($, { settings }) => $.evolve({ settings, busy: false, error: '' }),
    Changed: ($, { notice }) => $.evolve({ busy: false, notice, error: '' }).run(LoadAccounts.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    Selected: ($, { target }) => {
      const next = $.evolve({ ...selection(target, true), menu: null })
      const account = accountOf(target)
      return account === '' ? next : next.run(LoadSettings.make({ account }))
    },
    PressedBack: $ => $.evolve({ showDetail: false }),
    TypedQuery: ($, { value }) => $.evolve({ query: value }),
    TypedModelQuery: ($, { value }) => $.evolve({ modelQuery: value }),
    PickedTab: ($, { tab }) => $.evolve({ tab }),
    OpenedMenu: ($, { target, x, y }) => $.evolve({ menu: { target, x, y } }),
    ClosedMenu: $ => $.evolve({ menu: null }),
    PickedMenu: ($, { value }) => {
      const target = $.model.menu?.target ?? 'header'
      const closed = $.evolve({ menu: null })
      const selected = accountOf($.model.selected)
      const change = (fields: Omit<AccountModelSettingsChange, 'account'>) =>
        closed.evolve({ busy: true }).run(ChangeSettings.make({ change: { account: selected, ...fields } }))
      if (target === 'list') return value === 'add' ? closed.evolve({ addingAccount: true }) : closed.run(LoadAccounts.make())
      if (target === 'bulk') return change({ showAll: value === 'show-all' })
      if (target.startsWith('model:')) {
        const model = target.slice('model:'.length)
        if (value === 'remove-model') return change({ removeModel: model })
        return change({ model, move: value === 'up' ? 'up' : 'down' })
      }
      const account = target.startsWith('account:') ? accountOf(target) : selected
      const view = $.model.accounts.find(each => each.account.id === account)
      if (view === undefined) return closed
      if (value === 'rename')
        return closed
          .evolve({ ...selection(`account:${account}`, true), renaming: true, nameDraft: view.account.displayName })
          .run(LoadSettings.make({ account }))
      if (value === 'catalog') return closed.run(LoadSettings.make({ account }))
      if (value === 'remove') return closed.run(RemoveAccount.make({ account, name: view.account.displayName }))
      if (value === 'earlier' || value === 'later')
        return closed.evolve({ busy: true }).run(WriteAccount.make({ write: { _tag: 'Move', account, direction: value } }))
      return closed.evolve({ busy: true }).run(WriteAccount.make({ write: { _tag: 'Check', account } }))
    },
    ToggledShown: ($, { account, enabled }) => $.evolve({ busy: true }).run(WriteAccount.make({ write: { _tag: 'Enable', account, enabled } })),
    ToggledExtraUsage: ($, { account, enabled }) => $.evolve({ busy: true }).run(WriteAccount.make({ write: { _tag: 'ExtraUsage', account, enabled } })),
    PickedMode: ($, { value }) => $.run(ChangeSettings.make({ change: { account: accountOf($.model.selected), inherit: value === 'inherit' } })),
    PickedDefaultEffort: ($, { value }) =>
      $.run(ChangeSettings.make({ change: { account: accountOf($.model.selected), defaultEffort: value === 'auto' ? null : value } })),
    PickedEffort: ($, { model, value }) =>
      $.run(ChangeSettings.make({ change: { account: accountOf($.model.selected), model, effort: value === 'auto' ? null : value } })),
    PickedWindow: ($, { model, value }) =>
      $.run(ChangeSettings.make({ change: { account: accountOf($.model.selected), model, contextWindow: value === 'default' ? null : Number(value) } })),
    ToggledModel: ($, { model, shown }) => $.run(ChangeSettings.make({ change: { account: accountOf($.model.selected), model, shown } })),
    ToggledFavorite: ($, { model, favorite }) => $.run(ChangeSettings.make({ change: { account: accountOf($.model.selected), model, favorite } })),
    ToggledFold: $ => $.evolve({ expanded: open => !open }),
    ToggledAddingModel: $ => $.evolve({ addingModel: open => !open }),
    TypedCustomModel: ($, { value }) => $.evolve({ customModel: value }),
    SubmittedCustomModel: $ => {
      const id = $.model.customModel.trim()
      if (id === '') return $.evolve({})
      return $.evolve({ customModel: '', addingModel: false }).run(ChangeSettings.make({ change: { account: accountOf($.model.selected), addModel: id } }))
    },
    TypedName: ($, { value }) => $.evolve({ nameDraft: value }),
    SubmittedName: $ => {
      const name = $.model.nameDraft.trim()
      const account = accountOf($.model.selected)
      if (name === '' || account === '') return $.evolve({ renaming: false })
      return $.evolve({ renaming: false, busy: true }).run(WriteAccount.make({ write: { _tag: 'Rename', account, displayName: name } }))
    },
    CancelledName: $ => $.evolve({ renaming: false }),
    ToggledRecovery: $ => $.evolve({ recoveryOpen: open => !open }),
    PressedLiftHold: ($, { account }) => $.evolve({ busy: true }).run(WriteAccount.make({ write: { _tag: 'LiftHold', account } })),
    PressedCheck: ($, { account }) => $.evolve({ busy: true }).run(WriteAccount.make({ write: { _tag: 'Check', account } })),
    PressedMove: ($, { account, direction }) => $.evolve({ busy: true }).run(WriteAccount.make({ write: { _tag: 'Move', account, direction } })),
    ToggledAddingAccount: $ => $.evolve({ addingAccount: open => !open }),
    PressedAddKind: ($, { kind }) => $.evolve({ busy: true, addingAccount: false }).run(WriteAccount.make({ write: { _tag: 'Add', kind } })),
  },
  view: (h, model) => {
    const shownAccounts = model.accounts.filter(view => matches(view, model.query))
    const query = model.query.trim().toLowerCase()
    const shownProviders = model.providers.filter(provider => query === '' || provider.label.toLowerCase().includes(query))
    const selectedAccount = model.accounts.find(view => `account:${view.account.id}` === model.selected)
    const selectedProvider = model.providers.find(provider => `provider:${provider.id}` === model.selected)
    const cardMenu = (id: string) =>
      h.button
        .attr('type', 'button')
        .attr('aria-label', 'Account actions')
        .attr('aria-haspopup', 'menu')
        .attr('data-account-menu', id)
        .class(buttonClasses.iconSm)
        .on('click', ({ x, y }) => PanelMessage.OpenedMenu({ target: `account:${id}`, x, y }))
        .children(h.span.class(panelGlyphs.more).attr('aria-hidden', 'true'))
    const rail = h.nav
      .class(styles.rail)
      .attr('aria-label', 'Provider accounts')
      .children(
        h.div.class(styles.railTools).children(
          h.input
            .attr('type', 'search')
            .attr('aria-label', 'Search accounts')
            .attr('placeholder', 'Search accounts…')
            .attr('data-account-search', '')
            .class(styles.search)
            .value(model.query)
            .on('input', ({ value }) => PanelMessage.TypedQuery({ value })),
          h.button
            .attr('type', 'button')
            .attr('aria-label', 'Accounts list actions')
            .attr('aria-haspopup', 'menu')
            .attr('data-list-menu', '')
            .class(buttonClasses.iconSm)
            .on('click', ({ x, y }) => PanelMessage.OpenedMenu({ target: 'list', x, y }))
            .children(h.span.class(panelGlyphs.more).attr('aria-hidden', 'true')),
        ),
        shownAccounts.length === 0
          ? h.p
              .class(styles.note)
              .attr('data-accounts-empty', '')
              .children(
                model.accounts.length === 0 ? (model.loaded ? 'No accounts yet. Add an account to get started.' : 'Loading accounts…') : 'No accounts match.',
              )
          : h.ul.class(styles.cards).children(
              ...shownAccounts.map(view =>
                AccountParts.accountCard(h, {
                  view,
                  selected: model.selected === `account:${view.account.id}`,
                  onSelect: PanelMessage.Selected({ target: `account:${view.account.id}` }),
                  actions: [cardMenu(view.account.id)],
                  detail: 'plan',
                }),
              ),
            ),
        shownProviders.length === 0
          ? null
          : h.ul.class(styles.cards).children(
              ...shownProviders.map(provider =>
                AccountParts.providerCard(h, {
                  id: provider.id,
                  label: provider.label,
                  selected: model.selected === `provider:${provider.id}`,
                  onSelect: PanelMessage.Selected({ target: `provider:${provider.id}` }),
                }),
              ),
            ),
      )
    const detailBody = () => {
      if (selectedAccount !== undefined) {
        const account = selectedAccount.account.id
        const body =
          model.tab === 'models'
            ? modelsTab(h, model, account)
            : model.tab === 'settings'
              ? AccountDetail.settingsTab(h, model, selectedAccount)
              : AccountDetail.usageTab(h, model, selectedAccount)
        return [AccountDetail.accountHeader(h, model, selectedAccount), AccountDetail.tabStrip(h, model), body]
      }
      if (selectedProvider !== undefined)
        return [
          AccountDetail.providerHeader(h, selectedProvider),
          h.p
            .class(styles.notice)
            .children(
              selectedProvider.available
                ? `${selectedProvider.label} serves its models through this installation's own keys.`
                : `Add an API key for ${selectedProvider.label} to call its models.`,
            ),
        ]
      return [h.p.class(styles.empty).children('Select an account to manage its models, settings and usage.')]
    }
    const menu = Menu(h, {
      key: 'accounts-panel-menu',
      props: {
        open: model.menu !== null,
        items: menuEntries(model).map(entry => ({ value: entry.value, label: entry.label, disabled: entry.disabled === true })),
        anchor: { x: model.menu?.x ?? 0, y: model.menu?.y ?? 0, width: 0, height: 0 },
        side: 'bottom',
        align: 'end',
      },
      onEmit: {
        Picked: ({ value }) => PanelMessage.PickedMenu({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
        RequestedOpen: () => undefined,
        RequestedClose: () => PanelMessage.ClosedMenu(),
      },
      view: parts =>
        parts.positioner(h.div.class(headerChip.positioner)).children(
          parts
            .popup(h.div.class(headerChip.popup))
            .attr('data-panel-menu', model.menu?.target ?? '')
            .children(
              ...menuEntries(model).map(entry =>
                parts
                  .item({ element: h.div, value: entry.value })
                  .class(headerChip.entry)
                  .attr('data-menu-item', entry.value)
                  .attr('aria-disabled', entry.disabled === true ? 'true' : undefined)
                  .children(entry.label),
              ),
            ),
        ),
    })
    return h.div
      .class(styles.root)
      .attr('data-ai-accounts-panel', '')
      .attr('data-view', model.showDetail ? 'detail' : 'list')
      .children(
        h.header
          .class(styles.head)
          .children(
            h.div
              .class(styles.headText)
              .children(
                h.h2
                  .class(styles.title)
                  .children('AI accounts', h.span.class(styles.count).attr('data-accounts-count', '').children(String(model.accounts.length))),
                h.p.class(styles.subtitle).children('Manage your accounts and model settings.'),
              ),
            h.button
              .attr('type', 'button')
              .attr('data-add-account', '')
              .attr('aria-expanded', String(model.addingAccount))
              .class(buttonClasses.primarySm)
              .on('click', PanelMessage.ToggledAddingAccount())
              .children('Add account'),
          ),
        model.addingAccount
          ? h.div
              .class(styles.section)
              .attr('data-add-kinds', '')
              .children(
                h.p.class(styles.note).children('Connect a provider to choose your models and track usage.'),
                h.div.class(styles.kinds).children(
                  ...addableKinds.map(kind =>
                    h.button
                      .key(kind)
                      .attr('type', 'button')
                      .attr('data-add-kind', kind)
                      .attr('disabled', model.busy ? '' : undefined)
                      .class(buttonClasses.secondarySm)
                      .on('click', PanelMessage.PressedAddKind({ kind }))
                      .children(AccountParts.kindLabels[kind]),
                  ),
                ),
              )
          : null,
        model.error === '' ? null : h.p.attr('role', 'alert').attr('data-panel-error', '').class(styles.notice, inlineError).children(model.error),
        model.notice === '' ? null : h.p.attr('role', 'status').attr('data-panel-notice', '').class(styles.notice).children(model.notice),
        h.div.class(styles.body).children(
          h.div
            .class(model.showDetail ? styles.narrowHidden : '')
            .attr('data-column', 'list')
            .children(rail),
          h.div
            .class(model.showDetail ? '' : styles.narrowHidden)
            .attr('data-column', 'detail')
            .children(
              h.section
                .class(styles.detail)
                .attr('aria-label', 'Selected account')
                .children(...detailBody()),
            ),
        ),
        menu,
      )
  },
})

/** The panel on Effect UI: its reads and writes take this instance's connection and params (`local`), never a sibling's. */
export const AiAccountsPanel = AiAccountsPanelNoDeps.pipe(
  Component.provide([...panelLayers, RemoveAccount.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
)

export default { component: AiAccountsPanel, events: IslandEvents } satisfies IslandModule
