import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { contributeUi } from '@maocode/runtime-contracts/ui'
import { Clock, Effect, Option, Schema } from 'effect'
import { usageQuote } from './contracts.ts'
import { type QuoteBudget, type QuoteFacts, type QuotePrice, quoteTurn, type QuoteWindow } from './quote.ts'
import { priceTagEntries } from './ui-metadata.ts'

/**
 * Every figure is read by operation id and decoded with the few fields the quote needs, so the plugin depends on none of
 * the plugins it reads: any of them off, the quote keeps what the others answered (no price reads `?`, no account no share).
 */
const ContextLite = Schema.Struct({
  model: Schema.String,
  window: Schema.Struct({ used: Schema.Number }),
  prefix: Schema.Struct({ tokens: Schema.Number }),
  cache: Schema.NullOr(Schema.Struct({ cachedTokens: Schema.Number })),
})
const ThreadUsageLite = Schema.Struct({ turns: Schema.NullOr(Schema.Number), steps: Schema.Number })
const ReportLite = Schema.Struct({
  groups: Schema.Array(Schema.Struct({ calls: Schema.Number, inputTokens: Schema.Number, outputTokens: Schema.Number })),
})
const PriceLite = Schema.Struct({
  inputPerMillion: Schema.Number,
  outputPerMillion: Schema.Number,
  cachedInputPerMillion: Schema.optionalKey(Schema.Number),
})
const ModelsLite = Schema.Array(Schema.Struct({ id: Schema.String, provider: Schema.String, price: Schema.NullOr(PriceLite) }))
const AccountLite = Schema.NullOr(Schema.Struct({ id: Schema.String }))
const WindowLite = Schema.Struct({
  label: Schema.String,
  kind: Schema.String,
  usedPercent: Schema.Number,
  resetsAt: Schema.NullOr(Schema.Number),
  windowMinutes: Schema.NullOr(Schema.Number),
})
const AccountsLite = Schema.Array(
  Schema.Struct({ account: Schema.Struct({ id: Schema.String }), quota: Schema.NullOr(Schema.Struct({ windows: Schema.Array(WindowLite) })) }),
)
const BudgetsLite = Schema.Array(Schema.Struct({ id: Schema.String, metric: Schema.String, spent: Schema.Number, limit: Schema.Number }))

/** The plan windows a turn spends from; a per-model allowance never stands for the account. */
const planKinds = new Set(['session', 'weekly', 'monthly', 'other'])

/** The hours of this thread's history the output range reads: recent turns, not the whole thread. */
const recentHours = 12

const providerOf = (model: string) => model.slice(0, Math.max(0, model.indexOf('/')))

/** One operation's answer decoded, or `None` when the operation is missing, refused or answered another shape. */
const read = Effect.fn('price-tag read')(function* <A, I>(schema: Schema.Codec<A, I>, operation: string, input: Schema.Json) {
  const kernel = yield* Kernel
  const answered = yield* Effect.option(kernel.invokeEncoded(operation, input))
  return Option.flatMap(answered, Schema.decodeUnknownOption(schema))
})

const priceOf = (models: typeof ModelsLite.Type, model: string): QuotePrice | null => {
  const found = models.find(entry => entry.id === model || `${entry.provider}/${entry.id}` === model)
  return found?.price ?? null
}

/** The window a turn eats into first: the shortest plan window ai-accounts last read. */
const currentWindow = (windows: ReadonlyArray<typeof WindowLite.Type>) =>
  windows
    .filter(window => planKinds.has(window.kind))
    .toSorted((left, right) => (left.windowMinutes ?? Number.MAX_SAFE_INTEGER) - (right.windowMinutes ?? Number.MAX_SAFE_INTEGER))[0]

const quote = Effect.fn('price-tag quote')(function* (input: typeof usageQuote.input.Type) {
  const context = yield* read(
    ContextLite,
    'agent.context',
    input.model === undefined ? { threadId: input.thread } : { threadId: input.thread, model: input.model },
  )
  const model = input.model ?? Option.getOrNull(Option.map(context, found => found.model))
  const provider = model === null ? '' : providerOf(model)
  const [usage, report, models, payer, budgets] = yield* Effect.all(
    [
      read(ThreadUsageLite, 'usage.thread', { threadId: input.thread }),
      read(ReportLite, 'usage.report', { groupBy: 'hour', thread: input.thread }),
      model === null ? Effect.succeedNone : read(ModelsLite, 'models.list', { provider }),
      input.account !== undefined || model === null
        ? Effect.succeed(Option.some(input.account === undefined ? null : { id: input.account }))
        : read(AccountLite, 'models.account', { provider, model }),
      read(BudgetsLite, 'budgets.status', { thread: input.thread }),
    ],
    { concurrency: 'unbounded' },
  )
  const account = Option.getOrNull(payer)?.id ?? null
  const window = account === null ? null : yield* windowOf(account)
  const reportGroups = Option.match(report, { onNone: () => [], onSome: found => found.groups.slice(-recentHours) })
  const facts: QuoteFacts = {
    contextTokens: Option.match(context, { onNone: () => 0, onSome: found => found.window.used }),
    cachedPrefixTokens: Option.match(context, {
      onNone: () => 0,
      onSome: found => (found.cache !== null && found.cache.cachedTokens > 0 ? found.prefix.tokens : 0),
    }),
    draftChars: input.draftChars ?? 0,
    turns: Option.match(usage, { onNone: () => null, onSome: found => found.turns }),
    calls: Option.match(usage, { onNone: () => 0, onSome: found => found.steps }),
    outputPerCall: reportGroups.filter(group => group.calls > 0).map(group => group.outputTokens / group.calls),
    price: model === null ? null : Option.match(models, { onNone: () => null, onSome: found => priceOf(found, model) }),
    window,
    budgets: Option.getOrElse(budgets, (): ReadonlyArray<QuoteBudget> => []),
    fanout: input.fanout ?? 1,
  }
  yield* Effect.annotateCurrentSpan({ thread: input.thread, model: model ?? '', fanout: facts.fanout })
  return { model, account, ...quoteTurn(facts) }
})

/** The account's current window and the tokens this installation recorded on the account since it opened. */
const windowOf = Effect.fn('price-tag window')(function* (account: string) {
  const views = yield* read(AccountsLite, 'accounts.list', {})
  const view = Option.getOrUndefined(Option.map(views, found => found.find(entry => entry.account.id === account)))
  const window = view?.quota === null || view === undefined ? undefined : currentWindow(view.quota.windows)
  if (window === undefined) return null
  const now = yield* Clock.currentTimeMillis
  const opened = window.resetsAt === null || window.windowMinutes === null ? null : window.resetsAt - window.windowMinutes * 60_000
  const spent =
    opened === null || opened > now
      ? Option.none()
      : yield* read(ReportLite, 'usage.report', { groupBy: 'account', account, from: Math.max(0, Math.floor(opened)) })
  const tokensInWindow = Option.match(spent, {
    onNone: () => null,
    onSome: found => found.groups.reduce((total, group) => total + group.inputTokens + group.outputTokens, 0),
  })
  const length = window.windowMinutes === null ? null : window.windowMinutes * 60_000
  const elapsed = opened === null || length === null || length === 0 ? null : Math.min(1, Math.max(0, (now - opened) / length))
  return { account, label: window.label, usedPercent: window.usedPercent, tokensInWindow, elapsed } satisfies QuoteWindow
})

/**
 * Price tag: the composer quotes the next turn before it runs (`usage.quote`), as a quiet chip that turns to the warning
 * colour, and makes the thread's first Send ask once, when the account's window would end past 100 % at this pace or the
 * turn would push a budget past 80 %.
 * Off by default (writing plugins, rule 1), though it spends no tokens: it reads what other plugins already recorded.
 */
export const priceTagPlugin = () =>
  definePlugin({
    id: 'price-tag',
    version: '0.1.0',
    operations: [usageQuote],
    setup: Effect.succeed([
      contribute(usageQuote).impl({ name: 'estimate', strength: 'default', run: input => quote(input) }),
      contributeUi({ plugin: 'price-tag', entries: priceTagEntries }),
    ]),
  })
