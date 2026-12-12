import { AgentInfo } from '@notrecode/agent-loop/contracts'
import { ModelInfo } from '@notrecode/models/contracts'
import { Schema } from 'effect'

/** An account as the picker shows it: who pays, and whether it can pay right now. */
export const PickerAccount = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.String,
  provider: Schema.NullOr(Schema.String),
  /** Percent of the current window left; null when nobody measured it. */
  left: Schema.NullOr(Schema.Number),
  /** Why it cannot run a turn now (`Disabled`, `Signed out`, `Spent`); `''` when it can. */
  unavailable: Schema.String,
  /** When a spent account resets, epoch ms; null when unknown or not spent. */
  reset: Schema.NullOr(Schema.Number),
})
export type PickerAccount = typeof PickerAccount.Type

interface AccountFacts {
  readonly account: { readonly id: string; readonly displayName: string; readonly kind: string; readonly provider: string | null; readonly enabled: boolean }
  readonly auth: { readonly state: string } | null
  readonly quota: { readonly exhausted: boolean; readonly exhaustedUntil: number | null; readonly remainingPercent: number | null } | null
}

const unavailableReason = (view: AccountFacts, spent: boolean): string => {
  if (!view.account.enabled) return 'Disabled'
  if (view.auth?.state === 'unauthenticated') return 'Signed out'
  return spent ? 'Spent' : ''
}

/** The picker's state, owned by the shell: the catalog it lists, the query, and the highlighted row. */
export const PickerState = Schema.Struct({
  open: Schema.Boolean,
  query: Schema.String,
  /** The row the keys highlight; empty means the picked one, else the first available one. */
  active: Schema.String,
  agents: Schema.Array(AgentInfo),
  models: Schema.Array(ModelInfo),
  accounts: Schema.Array(PickerAccount),
  /** The CLIs whose model list a person asked to read (`List models…`): the catalog read starts them once. */
  readModels: Schema.Boolean,
  loading: Schema.Boolean,
  error: Schema.String,
})
export type PickerState = typeof PickerState.Type

export const pickerInitial: PickerState = {
  open: false,
  query: '',
  active: '',
  agents: [],
  models: [],
  accounts: [],
  readModels: false,
  loading: false,
  error: '',
}

/**
 * The picker opened or closed, keeping the last catalog it read: every open reads it again, and until it answers the rows
 * from the last open show at once instead of an empty "Loading…" list (owner round 13, r13-img4).
 */
export const pickerOpened = (state: PickerState): PickerState => ({ ...state, open: true, query: '', active: '', readModels: false, loading: true, error: '' })
export const pickerClosed = (state: PickerState): PickerState => ({
  ...state,
  open: false,
  query: '',
  active: '',
  readModels: false,
  loading: false,
  error: '',
})

/**
 * One model the thread can run, under the provider or CLI that serves it, with every account that can pay for it (the
 * details pane picks one). `listModels`: a CLI whose model list nobody read yet, which reads it when picked (opening the
 * picker never starts a CLI, owner round 37).
 */
export interface PickerRow {
  readonly key: string
  readonly label: string
  /** The runtime that lists the id (`codex`, `claude-code`…); `''` for a native model. */
  readonly agentId: string
  readonly model: string
  readonly available: boolean
  /** The provider of a native model; `''` for a CLI's. */
  readonly provider: string
  /** The header it sits under: the CLI's name, or the native model's provider. */
  readonly group: string
  /** Who can pay for it, in the order the accounts list gave; empty when it needs no account. */
  readonly accounts: ReadonlyArray<PickerAccount>
  readonly listModels: boolean
}

interface PickerGroup {
  readonly key: string
  readonly title: string
  readonly rows: ReadonlyArray<PickerRow>
}

/** Disabled and signed-out accounts cannot run a turn; a spent one can, once the person confirms. */
const pickable = (account: PickerAccount) => account.unavailable === '' || account.unavailable === 'Spent'
const usable = (account: PickerAccount) => account.unavailable === ''

/** The models a person can pick, grouped by who serves them, and what a picked row and account mean for a thread. */
export class Picker {
  /** An `accounts.list` row as the picker shows it, read at `now` (a hold that ended is no longer spent). */
  static account(view: AccountFacts, now: number): PickerAccount {
    const spent = view.quota?.exhausted === true && (view.quota.exhaustedUntil === null || view.quota.exhaustedUntil > now)
    const measured = view.quota?.exhausted === true ? null : (view.quota?.remainingPercent ?? null)
    return {
      id: view.account.id,
      name: view.account.displayName,
      kind: view.account.kind,
      provider: view.account.provider,
      left: spent ? 0 : measured,
      unavailable: unavailableReason(view, spent),
      reset: spent ? (view.quota?.exhaustedUntil ?? null) : null,
    }
  }

  static rows(input: {
    readonly agents: ReadonlyArray<AgentInfo>
    readonly models: ReadonlyArray<ModelInfo>
    readonly accounts: ReadonlyArray<PickerAccount>
    readonly query: string
  }): ReadonlyArray<PickerRow> {
    const accounts = new Map(input.accounts.map(account => [account.id, account]))
    const terms = input.query.toLowerCase().split(/\s+/u).filter(Boolean)
    const external = input.agents.filter(agent => agent.external === true && agent.available !== false)
    const choiceRows = external.flatMap(agent =>
      (agent.modelChoices ?? []).map((choice): PickerRow => {
        const payers = choice.accounts.flatMap(id => accounts.get(id) ?? [])
        return {
          key: `choice:${agent.id}:${choice.id}`,
          label: choice.id.startsWith(`${agent.id}/`) ? choice.id.slice(agent.id.length + 1) : choice.id,
          model: choice.id,
          agentId: agent.id,
          provider: '',
          group: agent.name ?? agent.id,
          accounts: payers,
          // An accounts list that could not be read leaves the catalog's own word.
          available: payers.length === 0 ? choice.available : payers.some(pickable),
          listModels: false,
        }
      }),
    )
    const unread = external.flatMap((agent): ReadonlyArray<PickerRow> =>
      (agent.modelChoices ?? []).length > 0 || agent.modelCatalog?.state !== 'unread'
        ? []
        : [
            {
              key: `list:${agent.id}`,
              label: 'List models…',
              model: '',
              agentId: agent.id,
              provider: '',
              group: agent.name ?? agent.id,
              accounts: [],
              available: true,
              listModels: true,
            },
          ],
    )
    const nativeRows = input.models.flatMap((model): ReadonlyArray<PickerRow> => {
      const payers = input.accounts.filter(account => account.kind === 'api' && account.provider === model.provider)
      if (payers.length === 0 && !model.available) return []
      return [
        {
          key: `model:${model.id}`,
          label: model.id.startsWith(`${model.provider}/`) ? model.id.slice(model.provider.length + 1) : model.id,
          model: model.id,
          agentId: '',
          provider: model.provider,
          group: model.provider,
          accounts: payers,
          available: payers.length === 0 ? model.available : payers.some(pickable),
          listModels: false,
        },
      ]
    })
    return [...choiceRows, ...unread, ...nativeRows].filter(row => {
      const names = row.accounts.map(account => `${account.name} ${account.id}`).join(' ')
      const searchable = `${row.model} ${row.provider} ${row.agentId} ${row.group} ${names}`.toLowerCase()
      return terms.every(term => searchable.includes(term))
    })
  }

  /** Rows under their provider or CLI, in first-seen order; groups with something to run first. */
  static groups(rows: ReadonlyArray<PickerRow>): ReadonlyArray<PickerGroup> {
    const groups = new Map<string, Array<PickerRow>>()
    for (const row of rows) groups.set(row.group, [...(groups.get(row.group) ?? []), row])
    return [...groups]
      .map(([title, listed]) => ({ key: `group:${title}`, title, rows: listed }))
      .toSorted((left, right) => Number(right.rows.some(row => row.available)) - Number(left.rows.some(row => row.available)))
  }

  /**
   * The account a pick of this row uses unless the person names one: the thread's own when this is its model, else the
   * usable one with the most left (a measured reading before an unknown one), else none.
   */
  static accountFor(row: PickerRow, selected: string, query = ''): PickerAccount | undefined {
    // A search that names a usable account ("personal") means that account: the row shows it and a pick runs on it. A
    // spent one still asks first, from its chip.
    const terms = query.toLowerCase().split(/\s+/u).filter(Boolean)
    const searched = row.accounts.find(account => usable(account) && terms.some(term => `${account.name} ${account.id}`.toLowerCase().includes(term)))
    if (searched !== undefined) return searched
    const own = row.accounts.find(account => account.id === selected && pickable(account))
    if (own !== undefined) return own
    return row.accounts.filter(usable).toSorted((left, right) => (right.left ?? -1) - (left.left ?? -1))[0]
  }

  /**
   * The account a row names: one a search names when it can pay (a spent one included, whose pick asks first), else
   * `accountFor`'s. A signed-out or disabled account cannot run the row, so it is never shown as the payer.
   */
  static shownAccount(row: PickerRow, selected: string, query = ''): PickerAccount | undefined {
    const terms = query.toLowerCase().split(/\s+/u).filter(Boolean)
    const searched = row.accounts.find(account => pickable(account) && terms.some(term => `${account.name} ${account.id}`.toLowerCase().includes(term)))
    return searched ?? Picker.accountFor(row, selected, query)
  }

  /** The key the next arrow press lands on, wrapping through the available rows. */
  static nextKey(rows: ReadonlyArray<PickerRow>, active: string, delta: number): string {
    const available = rows.filter(row => row.available)
    if (available.length === 0) return ''
    const current = available.findIndex(row => row.key === active)
    const index = current === -1 ? (delta > 0 ? 0 : available.length - 1) : (current + delta + available.length) % available.length
    return available[index]?.key ?? ''
  }

  /**
   * The id a turn names: a CLI's bare id carries its runtime (`codex/gpt-5`), so the route alone says which CLI runs it.
   * An id that already names its provider (OpenCode's `deepseek/flash`) goes as the CLI listed it.
   */
  static runnableId(row: PickerRow): string {
    return row.agentId === '' || row.model.includes('/') ? row.model : `${row.agentId}/${row.model}`
  }

  /**
   * What a pick means for the thread: a CLI's model runs on that CLI; a native model keeps the thread's native agent (a
   * thread on a CLI moves to the installation's native one); the account is the one named, else `accountFor`'s.
   */
  static choiceOf(input: {
    readonly row: PickerRow
    readonly account: string | undefined
    readonly currentAgent: string
    readonly selectedAccount: string
    readonly query: string
    readonly agents: ReadonlyArray<AgentInfo>
  }) {
    const onCli = input.agents.some(agent => agent.id === input.currentAgent && (agent.external === true || agent.harness != null))
    const native = input.agents.find(agent => agent.external !== true && agent.harness == null && agent.isDefault)?.id ?? ''
    const named = input.row.accounts.find(account => account.id === input.account && pickable(account))
    const payer = named ?? Picker.accountFor(input.row, input.selectedAccount, input.query)
    return {
      agentId: input.row.agentId === '' ? (onCli ? native : input.currentAgent) : input.row.agentId,
      model: Picker.runnableId(input.row),
      account: payer?.id ?? '',
      accountName: payer?.name ?? '',
    }
  }
}
