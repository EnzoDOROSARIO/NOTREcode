/**
 * The palette's tabs past Everything (DSH's Threads / Messages / Files / Backlog): the `PaletteScope`s plugins contribute
 * to `ui.contributions`, each one query the page calls for a typed text and, before anything is typed, the rows it lists
 * at rest (Recent threads). The page knows no scope by name, so a plugin that is off takes its tab with it.
 */
import { PaletteScope, uiContributions } from '@notrecode/runtime-contracts/ui'
import { Clock, Effect, Schema } from 'effect'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { MentionTemplating } from '@notrecode/threads/web/mention-templates'
import { SourceReads } from '@notrecode/threads/web/source-reads'

/** One row a scope listed, drawn from its templates: what a pick opens (`target`), its lines and its state's word. */
export const ScopeRow = Schema.Struct({
  target: Schema.String,
  label: Schema.String,
  detail: Schema.String,
  /** The first `state` template that filled (`working`, `failed`…), or `''`. */
  state: Schema.String,
})
export type ScopeRow = typeof ScopeRow.Type

/** What one read answered: the scopes on offer, each one's rows by scope id, and what could not be read. */
export const ScopesRead = Schema.Struct({
  scopes: Schema.Array(PaletteScope),
  rows: Schema.Record(Schema.String, Schema.Array(ScopeRow)),
  error: Schema.String,
})
export type ScopesRead = typeof ScopesRead.Type

/** Rows read at rest per scope, and for a query: enough for a tab of its own; Everything shows the first few. */
const restLimit = 6
const searchLimit = 20

const { fieldOf, textOf, listAt } = MentionTemplating

const asJson = Schema.decodeUnknownEffect(Schema.Json)

const isRecord = (value: Schema.Json): value is { readonly [key: string]: Schema.Json } => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The call failed: `null` when the plugin behind it is off (no rows, no note), else a note naming the scope. */
const settled = <A>(title: string, notes: Array<string>, effect: Effect.Effect<A, unknown>): Effect.Effect<A | null> =>
  effect.pipe(
    Effect.catchIf(SourceReads.pluginOff, () => Effect.succeed(null)),
    Effect.catch(error => Effect.sync(() => (notes.push(`${title}: ${describeError(error)}`), null))),
  )

/** One scope's rows for a query (`''`: its rows at rest), its facts read for all of them at once. */
const readScope = Effect.fn('palette scope read')(function* (input: {
  readonly scope: PaletteScope
  readonly query: string
  readonly threadId: string
  readonly notes: Array<string>
}) {
  const client = yield* KernelClient
  const scope = input.scope
  const read = input.query === '' ? scope.recent : scope.search
  if (read === undefined) return []
  const placeholders = { query: input.query, threadId: input.threadId, limit: input.query === '' ? restLimit : searchLimit }
  const answer = yield* settled(
    scope.title,
    input.notes,
    client.invokeById(read.operation, SourceReads.inputOf(read.input, placeholders)).pipe(Effect.flatMap(asJson)),
  )
  const listed = answer === null ? [] : listAt(answer, read.list)
  const targetOf = (row: Schema.Json) => (read.target === undefined ? textOf(row) : textOf(fieldOf(row, read.target)))
  const targets = listed.map(targetOf).filter(target => target !== '')
  const facts = scope.facts
  const factsAnswer =
    facts === undefined || targets.length === 0
      ? null
      : yield* settled(
          scope.title,
          input.notes,
          client.invokeById(facts.operation, SourceReads.inputOf(facts.input, { ...placeholders, targets })).pipe(Effect.flatMap(asJson)),
        )
  const factRows = facts === undefined || factsAnswer === null ? [] : listAt(factsAnswer, facts.list)
  const factsOf = (target: string) => factRows.find(row => facts !== undefined && textOf(fieldOf(row, facts.match)) === target)
  const now = yield* Clock.currentTimeMillis

  return listed.flatMap((row): ReadonlyArray<ScopeRow> => {
    const target = targetOf(row)
    if (target === '') return []
    const known = factsOf(target)
    const over = { row: known !== undefined && isRecord(row) ? { ...row, facts: known } : row, now, target }
    return [
      {
        target,
        label: MentionTemplating.filled(read.label, over)[0] ?? target,
        detail: MentionTemplating.filled(read.detail, over).join(' · '),
        state: MentionTemplating.filled(scope.state, over)[0] ?? '',
      },
    ]
  })
})

const forThread = (scopes: ReadonlyArray<PaletteScope>, threadId: string) => scopes.filter(scope => scope.needsThread !== true || threadId !== '')

/**
 * The tabs the last read offered, kept for the page's life: the next open draws them in its first frame, as Raycast's
 * and Linear's palettes keep their filters, instead of Everything alone until its read answers. The read replaces them.
 */
let known: ReadonlyArray<PaletteScope> = []

/**
 * Every scope on offer and its rows for a query, read at once: the scopes come from `ui.contributions` at each read, so
 * a plugin turned on or off while the palette is open changes its tabs. A scope that needs a thread is left out while
 * none is focused.
 */
const read = Effect.fn('palette scopes read')(function* (input: { readonly query: string; readonly threadId: string }) {
  const client = yield* KernelClient
  const notes: Array<string> = []
  const contributions = yield* settled('Tabs', notes, client.invoke(uiContributions, {}))
  const offered = (contributions ?? []).flatMap(entry => (entry._tag === 'PaletteScope' ? [entry] : [])).toSorted((left, right) => left.rank - right.rank)
  if (contributions !== null) known = offered
  const scopes = forThread(offered, input.threadId)
  const rows = yield* Effect.forEach(
    scopes,
    scope => readScope({ scope, query: input.query, threadId: input.threadId, notes }).pipe(Effect.map(found => [scope.id, found] as const)),
    {
      concurrency: 'unbounded',
    },
  )

  return { scopes, rows: Object.fromEntries(rows), error: notes.join(' · ') } satisfies ScopesRead
})

/** The scope a typed `<prefix>:` names, and the query after it; `>` asks for the commands alone. */
const prefixed = (query: string, scopes: ReadonlyArray<PaletteScope>): { readonly scope: string; readonly rest: string } | null => {
  if (query.startsWith('>')) return { scope: '>', rest: query.slice(1).trimStart() }
  const match = /^([a-z]):\s?(.*)$/su.exec(query)
  const scope = match === null ? undefined : scopes.find(candidate => candidate.prefix === match[1])
  return scope === undefined ? null : { scope: scope.id, rest: match?.[2] ?? '' }
}

/** The query that lists the prefixes, as VS Code's and DSH's `?`. */
const help = '?'

/** Every prefix on offer: each scope's letter that has one, in rank order, then the palette's own `>` for the commands. */
const prefixes = (scopes: ReadonlyArray<PaletteScope>): ReadonlyArray<{ readonly prefix: string; readonly title: string }> => [
  ...scopes.flatMap(scope => (scope.prefix === undefined ? [] : [{ prefix: `${scope.prefix}:`, title: scope.title }])),
  { prefix: '>', title: 'Commands' },
]

export class PaletteScopes {
  static readonly read = read
  static readonly prefixed = prefixed
  /** The tabs the last read offered, for a thread or none: what an open draws before its own read answers. */
  static readonly known = (threadId: string): ReadonlyArray<PaletteScope> => forThread(known, threadId)
  static readonly help = help
  static readonly prefixes = prefixes
}
