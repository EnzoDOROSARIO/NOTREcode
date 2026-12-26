import type { Schema } from 'effect'
import type { AccountId, AccountKind } from './contracts.ts'
import type { ProviderModelRow, ProviderModels } from './panel-contracts.ts'

/**
 * One provider's allowed models, as the Accounts page's row draws them: the ids a person set beside the ids that
 * provider's CLI answers, so every account of that provider can be read at a glance. The list is the provider's own
 * setting (`ai-accounts.cli.<kind>.only`), read at every call and never copied into an account, which is why an account
 * added later follows it without anything to do (plans/work/provider-models.md).
 */

/** The kinds a subscription runs as: the six a list can be set for. */
export type CliKind = Exclude<AccountKind, 'api'>

/** The ids a provider's CLI answers, and the aliases among them (`opus` resolving to `claude-opus-5-6`). */
export interface ProviderCatalog {
  readonly ids: ReadonlyArray<string>
  readonly aliases: Readonly<Record<string, string>> | undefined
}

/** One row per id: what a person set first, in their own order, then what the CLI offers and it leaves out. */
export const providerModelRows = (input: {
  readonly list: ReadonlyArray<string> | null
  readonly catalog: ProviderCatalog
}): ReadonlyArray<ProviderModelRow> => {
  const offered = new Set(input.catalog.ids)
  const aliases = input.catalog.aliases ?? {}
  const named = input.list ?? []
  const tail = input.catalog.ids.filter(id => !named.includes(id))

  return [...new Set([...named, ...tail])].map(id => ({
    id,
    allowed: input.list === null || named.includes(id),
    offered: offered.has(id),
    aliasOf: aliases[id] ?? null,
  }))
}

/**
 * The answer: the list (`null` when nobody set one, which is every model including the ones a provider ships later),
 * the rows, the counts the row line shows, where the list bites beyond this app, and how many accounts still lack it.
 */
export const providerModelsAnswer = (input: {
  readonly kind: AccountKind
  readonly accounts: ReadonlyArray<AccountId>
  readonly list: ReadonlyArray<string> | null
  readonly catalog: ProviderCatalog
  readonly enforcedBy: ProviderModels['enforcedBy']
  readonly outOfSync: number
}): ProviderModels => {
  const models = providerModelRows({ list: input.list, catalog: input.catalog })
  const allowed = models.filter(model => model.allowed).length
  const offered = models.filter(model => model.offered).length

  return {
    kind: input.kind,
    accounts: [...input.accounts],
    list: input.list === null ? null : [...input.list],
    models: [...models],
    counts: { allowed, offered, notAllowed: models.filter(model => model.offered && !model.allowed).length, accounts: input.accounts.length },
    enforcedBy: input.enforcedBy,
    outOfSync: input.outOfSync,
  }
}

/** What one change asks a provider's list to become, before anything is written. */
export type ProviderListChange =
  /** Take the list away: every model, including the ones the provider ships later. */
  | { readonly _tag: 'every' }
  | { readonly _tag: 'list'; readonly ids: ReadonlyArray<string> }
  /** Ids and `every` in one call: two intents, and a person cannot answer both. */
  | { readonly _tag: 'mixed' }
  /** The change would leave the provider allowing nothing, so every turn would be refused. */
  | { readonly _tag: 'empty' }

/**
 * The list a change asks for, worked out before it is written and before a person is asked, so the words a person
 * reads and the list that is saved are the same list: the ids kept keep their place, the disallowed ones go, the
 * allowed ones are added in their order.
 */
export const providerListAfter = (input: {
  readonly list: ReadonlyArray<string> | null
  readonly change: { readonly allow?: ReadonlyArray<string> | undefined; readonly disallow?: ReadonlyArray<string> | undefined; readonly every?: boolean | undefined }
}): ProviderListChange => {
  const names = (input.change.allow?.length ?? 0) + (input.change.disallow?.length ?? 0) > 0
  if (input.change.every === true) return names ? { _tag: 'mixed' } : { _tag: 'every' }
  const kept = (input.list ?? []).filter(id => !(input.change.disallow ?? []).includes(id))
  const ids = [...new Set([...kept, ...(input.change.allow ?? [])])]

  return ids.length === 0 ? { _tag: 'empty' } : { _tag: 'list', ids }
}

/**
 * The one call that stores a provider's list: the plugin's own setting, written through the config plugin. `null` takes
 * the setting away, which is what "every model, including the ones it ships later" is.
 */
export const providerListWrite = (
  kind: string,
  value: ReadonlyArray<string> | null,
): { readonly operationId: string; readonly input: Schema.Json } => {
  const key = `ai-accounts.cli.${kind}.only`

  return value === null ? { operationId: 'config.unset', input: { key } } : { operationId: 'config.set', input: { key, value: [...value] } }
}

/**
 * A list as a person reads it in one line: `every model`, at most five ids and a count of the rest, so a card or a
 * refusal never grows with the catalog.
 */
export const describeList = (list: ReadonlyArray<string> | null): string => {
  if (list === null) return 'every model'
  if (list.length === 0) return 'no model'
  const shown = list.slice(0, 5).join(', ')

  return list.length > 5 ? `${shown} and ${list.length - 5} more` : shown
}
