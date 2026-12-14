import type { PaletteScope, RowKind } from '@notrecode/runtime-contracts/ui'
import { Record, type Schema } from 'effect'
import { fuzzyRank } from '@notrecode/threads/web/fuzzy'
import type { PaletteEntry, PaletteQuery, ShellAction } from '../shell-actions.ts'
import type { PaletteContext, PaletteRow } from './palette.ts'
import { MentionTemplating } from '@notrecode/threads/web/mention-templates'
import { PaletteScopes, type ScopeRow } from './palette-scopes.ts'
import { ToolCatalog } from './palette-tool-catalog.ts'
import type { PaletteTool } from './palette-tools.ts'
import type { RowObject } from './row-object.ts'
import { rowActions } from './row-actions.ts'

/**
 * What the palette lists and in which keyboard order, in the palette's own chunk: the page's entry carries none of it.
 */

/** The headings of the palette's own rows; a scope's rows sit under its title, or its rows at rest under theirs. */
const groups = { context: 'This thread', actions: 'Actions', tools: 'Operations', prefixes: 'Prefixes' } as const

/** Rows per scope in Everything: a glance; the scope's own tab lists all it read. */
const everythingPerScope = 4

const wordsStart = (query: string, text: string) => {
  const words = text.toLowerCase().split(/[^a-z0-9]+/u)
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(part => part !== '')
    .every(part => words.some(word => word.startsWith(part)))
}

/** One word of a row's text, and where it starts: an earlier word reads as a better match. */
interface RowWord {
  readonly word: string
  readonly at: number
}

const wordsIn = (text: string): ReadonlyArray<RowWord> => [...text.toLowerCase().matchAll(/[a-z0-9]+/gu)].map(match => ({ word: match[0], at: match.index }))

/** How well one query word names one word of a row: the word itself, then one it starts, then one that holds it. */
const wordMatch = (part: string, words: ReadonlyArray<RowWord>): { readonly tier: number; readonly at: number } | null => {
  const exact = words.find(entry => entry.word === part)
  if (exact !== undefined) return { tier: 3, at: exact.at }
  const prefix = words.find(entry => entry.word.startsWith(part))
  if (prefix !== undefined) return { tier: 2, at: prefix.at }
  const inside = words.find(entry => entry.word.includes(part))
  return inside === undefined ? null : { tier: 1, at: inside.at }
}

/**
 * One row's quality for a query (owner 2026-12-08: "work" led with commands whose keywords said "workspace", above
 * "Open Work"). Raycast and Linear rank by match quality across groups: a word the label names exactly beats one it
 * starts, which beats a keyword's or a description's, and the earliest match in the shortest label wins a tie. A query
 * word no label, keyword or description names leaves the row out.
 */
const qualityOf = (row: PaletteRow, query: string): { readonly tier: number; readonly at: number } | null => {
  const parts = query
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(part => part !== '')
  if (parts.length === 0) return null
  const label = wordsIn(row.label)
  const keywords = wordsIn(row.keywords ?? '')
  const description = wordsIn(row.description)
  let tier = Number.POSITIVE_INFINITY
  let at = 0
  for (const part of parts) {
    const own = wordMatch(part, label)
    // A label match outranks every keyword one (4× the tiers), and a description is the last fallback.
    let best = own === null ? null : { tier: own.tier * 4, at: own.at }
    if (best === null) {
      const keyword = wordMatch(part, keywords)
      if (keyword !== null) best = { tier: keyword.tier, at: keyword.at }
    }
    if (best === null) {
      const described = wordMatch(part, description)
      if (described !== null) best = { tier: described.tier - 4, at: described.at }
    }
    if (best === null) return null
    tier = Math.min(tier, best.tier)
    at += best.at
  }
  return { tier, at }
}

/**
 * The rows a query names, best match first, as Raycast's and Linear's command menus order them: the group never puts a
 * worse match above a better one, and this palette's own group (what the focused thread can do now) leads a tie.
 */
const rankRows = (rows: ReadonlyArray<PaletteRow>, query: string): ReadonlyArray<PaletteRow> => {
  const needle = query.trim()
  if (needle === '') return rows
  const contextual = (row: PaletteRow) => (row.group === groups.context ? 0 : 1)
  return rows
    .flatMap((row, index) => {
      const quality = qualityOf(row, needle)
      return quality === null ? [] : [{ row, index, quality }]
    })
    .sort(
      (left, right) =>
        right.quality.tier - left.quality.tier ||
        left.row.label.length - right.row.label.length ||
        left.quality.at - right.quality.at ||
        contextual(left.row) - contextual(right.row) ||
        left.index - right.index,
    )
    .map(entry => entry.row)
}

/**
 * The shell actions' rows for this context. A row marked `onQuery` (the theme switch, the profile picker) is listed
 * only for a query whose every word starts one of its own ("dark", "theme", "profile"): a subsequence would offer
 * "Theme: follow the system" for most queries, and the resting list stays short.
 */
const actionRows = (input: {
  readonly actions: ReadonlyArray<ShellAction>
  readonly query: PaletteQuery
  readonly queried: Record.ReadonlyRecord<string, Schema.Json>
  /** The nested page open (`page:<action>`): its action's rows alone, every one of them. */
  readonly page?: string | undefined
}): ReadonlyArray<PaletteRow> =>
  input.actions.flatMap(action => {
    const listedEntries = [...action.palette(input.query), ...(action.rows?.listed(input.query, input.queried[action.name]) ?? [])]
    // Two rows of one action with no key of their own would share one, and the list cannot draw two siblings alike.
    const entries = listedEntries.map((entry, index) => (entry.key !== undefined || listedEntries.length === 1 ? entry : { ...entry, key: String(index) }))
    const row = (entry: PaletteEntry<Schema.Json>, group: string): PaletteRow => {
      const built: PaletteRow = {
        key: `action:${action.name}${entry.key === undefined ? '' : `:${entry.key}`}`,
        label: entry.label,
        description: entry.description ?? '',
        keywords: entry.keywords,
        action: { _tag: 'Page', name: action.name, input: entry.input },
        group,
      }
      return entry.previews === true ? { ...built, previews: true } : built
    }
    // The page's own rows: its choices, never the ways in that lead to it.
    if (input.page !== undefined)
      return input.page === pageOf(action.name) ? entries.filter(entry => entry.pageParent !== true).map(entry => row(entry, entry.page ?? action.title)) : []
    const typed = input.query.query.trim()
    const listed = entries
      .filter(entry => entry.pageParent !== true)
      .filter(entry => entry.onQuery !== true || (typed !== '' && wordsStart(typed, `${entry.label} ${entry.keywords}`)))
      .map(entry => row(entry, entry.contextual === true ? groups.context : groups.actions))
    // The ways into a page: the ones an action declares (`Change theme…`, `Appearance`), or its first row's page under the
    // page's own name. At rest, or for a query whose words start the page's own: a letter-by-letter match lists every page.
    const pages = entries.filter(entry => entry.page !== undefined)
    const aliases = pages.filter(entry => entry.pageParent === true)
    const ways = aliases.length > 0 ? aliases : pages.slice(0, 1)
    const named = ways.filter(entry => typed === '' || wordsStart(typed, `${entry.label} ${entry.keywords}`))
    const parents: ReadonlyArray<PaletteRow> = named.map((entry, index) => ({
      ...row(entry, groups.actions),
      // One way in keeps the page's own key; several name themselves (`Change theme…`, `Appearance`).
      key: `action:${action.name}:page${aliases.length > 1 ? `:${entry.key ?? String(index)}` : ''}`,
      label: entry.pageParent === true ? entry.label : (entry.page ?? entry.label),
      description: '',
      opens: pageOf(action.name),
    }))
    return [...parents, ...listed]
  })

/** The nested page of one action's rows. */
const pageOf = (action: string) => `page:${action}`

const readableWords = (id: string) => id.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/[._-]+/gu, ' ')

const toolDescription = (tool: PaletteTool): string => {
  if (tool.description === tool.operation) return ''
  const first = tool.description.split(/(?<=\.)\s+|\bRuns only when\b/iu)[0]?.trim() ?? ''
  return first.length <= 120 ? first : `${first.slice(0, 117).replace(/\s+\S*$/u, '')}…`
}

/**
 * The operation rows of one `tools.list` answer, by its identity: a row's description and keywords take three regular
 * expressions, and rebuilding every operation's row on each keystroke was the palette's top cost (`verification/bench/web-frame`).
 */
const toolRowsOf = new WeakMap<ReadonlyArray<PaletteTool>, ReadonlyArray<PaletteRow>>()

const toolRows = (tools: ReadonlyArray<PaletteTool>): ReadonlyArray<PaletteRow> => {
  const known = toolRowsOf.get(tools)
  if (known !== undefined) return known
  const rows = buildToolRows(tools)
  toolRowsOf.set(tools, rows)
  return rows
}

const buildToolRows = (tools: ReadonlyArray<PaletteTool>): ReadonlyArray<PaletteRow> =>
  tools.map(tool => ({
    key: `tool:${tool.operation}`,
    label: ToolCatalog.title(tool),
    description: toolDescription(tool),
    keywords: readableWords(tool.operation),
    action: { _tag: 'OpenTool', operation: tool.operation },
    group: groups.tools,
  }))

/**
 * The tools a query names: a word of the query starts a word of the row's label or of its operation id, the id it
 * matches exactly first. A description is a fallback for a word no label starts, not a way in for every row: the
 * subsequence match that fills the mention surfaces lists every operation that spells a query out letter by letter.
 */
const rankTools = (rows: ReadonlyArray<PaletteRow>, query: string, inThread: boolean): ReadonlyArray<PaletteRow> => {
  const normalized = readableWords(query).toLowerCase()
  // A query with no letter or digit (`/`, `@`) has no word to start one: `wordsStart` would pass every row.
  if (!/[a-z0-9]/u.test(normalized)) return []
  const rank = (row: PaletteRow) => {
    if (row.keywords.toLowerCase() === normalized) return 3
    if (!wordsStart(normalized, `${row.label} ${row.keywords}`)) return 0
    return inThread && row.key.startsWith('tool:threads.') ? 2 : 1
  }
  const named = rows.filter(row => wordsStart(normalized, `${row.label} ${row.keywords}`))
  if (named.length > 0) return [...named].sort((left, right) => rank(right) - rank(left))
  return rows.filter(row => wordsStart(normalized, row.description))
}

/** A JSON object: the targets a command's nested input (a panel's params) fills. */
const isJsonObject = (value: Schema.Json): value is { readonly [key: string]: Schema.Json } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A target in a command's input: a string that holds `{target}` yields it, and an object's values fill the same way. */
const openValue = (value: Schema.Json, target: string): Schema.Json =>
  typeof value === 'string' ? value.replaceAll('{target}', target) : isJsonObject(value) ? Record.map(value, nested => openValue(nested, target)) : value

/** A scope's `open` input with `{target}` filled in its strings: the page command a pick runs. */
const openInput = (input: Record.ReadonlyRecord<string, Schema.Json>, target: string): Schema.Json => Record.map(input, value => openValue(value, target))

const scopeRows = (scope: PaletteScope, rows: ReadonlyArray<ScopeRow>, group: string): ReadonlyArray<PaletteRow> =>
  rows.map(row => ({
    key: `scope:${scope.id}:${row.target}`,
    label: row.label,
    description: row.detail,
    keywords: '',
    action: { _tag: 'Page', name: scope.open.command.replace(/^page\./u, ''), input: openInput(scope.open.input, row.target) },
    group,
    state: row.state,
  }))

/** The `?` list: one row per prefix, a pick types it (`page.palette.open` with it as the query, for a caller outside). */
const prefixRows = (scopes: ReadonlyArray<PaletteScope>): ReadonlyArray<PaletteRow> =>
  PaletteScopes.prefixes(scopes).map(entry => ({
    key: `prefix:${entry.prefix.replace(/:$/u, '')}`,
    label: entry.title,
    description: '',
    keywords: '',
    action: { _tag: 'Page', name: 'palette.open', input: { query: entry.prefix } },
    group: groups.prefixes,
    fills: entry.prefix,
  }))

/** Everything's way to the operations a query names: a pick types `>` before the query, the commands tab. */
const operationsRow = (query: string, count: number): ReadonlyArray<PaletteRow> =>
  count === 0
    ? []
    : [
        {
          key: 'operations',
          label: `${count === 1 ? '1 operation matches' : `${count} operations match`} “${query}”`,
          description: '',
          keywords: '',
          action: { _tag: 'Page', name: 'palette.open', input: { query: `${commandsOnly}${query}` } },
          group: groups.tools,
          fills: `${commandsOnly}${query}`,
        },
      ]

/** The nested page of one row's actions (Mod+.): a page, so the tabs, Backspace and Esc treat it as one. */
export const objectPage = 'page:object'

/** The quick-add page of one scope's `capture` (`PaletteScope.capture`): its columns, and the title typed so far. */
export const capturePage = (scope: string) => `capture:${scope}`

/** A letter or a digit: a query with none (`/`, `@`) names no word to create from. */
const namesWords = (query: string) => /[\p{L}\p{N}]/u.test(query)

/** Nothing the query names exactly: the words of a row that would be a create's duplicate are the same text. */
const exactMatch = (rows: ReadonlyArray<{ readonly label: string }>, query: string) => {
  const needle = query.trim().toLowerCase()
  return rows.some(row => row.label.trim().toLowerCase() === needle)
}

/** What one `capture.input` holds for a typed text: `text` always, `status` from a column's row. */
const captureInput = (
  input: Record.ReadonlyRecord<string, Schema.Json>,
  text: string,
  status: string | undefined,
): Record.ReadonlyRecord<string, Schema.Json> => ({ ...input, text, ...(status === undefined ? {} : { status }) })

/**
 * The row that turns the typed text into an item (`PaletteScope.capture`), or none: the scope declares no create, the
 * field is empty, the query names no word, or a row already answers it exactly (typing a title that exists opens it).
 */
const createRows = (input: {
  readonly scope: PaletteScope
  readonly query: string
  readonly group: string
  /** The rows the query already lists: a create appears only when none names the text exactly. */
  readonly listed: ReadonlyArray<{ readonly label: string }>
}): ReadonlyArray<PaletteRow> => {
  const capture = input.scope.capture
  const query = input.query.trim()
  if (capture === undefined || query === '' || !namesWords(query) || exactMatch(input.listed, query)) return []
  const label = MentionTemplating.filled(capture.label, { row: { query }, now: 0 })[0]
  if (label === undefined) return []
  return [
    {
      key: `capture:${input.scope.id}`,
      label,
      description: '',
      keywords: '',
      action: {
        _tag: 'Capture',
        scope: input.scope.id,
        operation: capture.operation,
        input: captureInput(capture.input, query, undefined),
        ...(capture.list === undefined ? {} : { list: capture.list }),
      },
      group: input.group,
    },
  ]
}

/** The quick add's columns, one row each (`New backlog item`): the title typed is in the field above them. */
const columnRows = (scope: PaletteScope, query: string): ReadonlyArray<PaletteRow> => {
  const capture = scope.capture
  const title = query.trim()
  if (capture === undefined || title === '') return []
  return capture.statuses.map(status => ({
    key: `${capturePage(scope.id)}:${status.value}`,
    label: status.label,
    description: '',
    keywords: '',
    action: {
      _tag: 'Capture' as const,
      scope: scope.id,
      operation: capture.operation,
      input: captureInput(capture.input, title, status.value),
      ...(capture.list === undefined ? {} : { list: capture.list }),
    },
    group: capture.title,
  }))
}

/** The row that announces one made item, opening it: the scope's `open` on the item's `search.target` field. */
const madeRows = (scope: PaletteScope, items: ReadonlyArray<Schema.Json>): ReadonlyArray<PaletteRow> => {
  const capture = scope.capture
  if (capture === undefined) return []
  const targetPath = scope.search.target ?? 'id'
  return items.flatMap(item => {
    const label = MentionTemplating.filled(capture.made.label, { row: item, now: 0 })[0]
    const target = MentionTemplating.textOf(MentionTemplating.fieldOf(item, targetPath))
    if (label === undefined || target === '') return []
    return [
      {
        key: `capture:${scope.id}:made:${target}`,
        label,
        description: MentionTemplating.filled(capture.made.detail, { row: item, now: 0 }).join(' · '),
        keywords: '',
        action: { _tag: 'Page' as const, name: scope.open.command.replace(/^page\./u, ''), input: openInput(scope.open.input, target) },
        group: scope.title,
        state: 'done',
      },
    ]
  })
}

/** The row under Actions that opens a capture's quick add, for a query whose words start its title. */
const captureActions = (scopes: ReadonlyArray<PaletteScope>, query: string): ReadonlyArray<PaletteRow> =>
  scopes.flatMap(scope => {
    const capture = scope.capture
    if (capture === undefined) return []
    if (query !== '' && !wordsStart(query, `${capture.title} ${scope.title}`)) return []
    return [
      {
        key: `capture:${scope.id}:page`,
        label: capture.title,
        description: '',
        keywords: `${scope.title} add create capture new`,
        action: { _tag: 'Page' as const, name: 'palette.open', input: { query: '' } },
        group: groups.actions,
        opens: capturePage(scope.id),
      },
    ]
  })

/** The keys a row's first two actions answer, Raycast's: Enter the primary, Mod+Enter the secondary. */
const objectKeys: ReadonlyArray<ReadonlyArray<string>> = [['Enter'], ['Mod', 'Enter']]

/** One row's heading: its kind and its first line (`Thread: Fix the login`). */
const objectHeading = (kind: RowKind, object: RowObject) => (object.label === '' ? `${kind.title} ${object.id}` : `${kind.title}: ${object.label}`)

/** Under the row's heading (`Thread: Fix login`) an action reads as its verb: `threads.setProject` → Set Project. */
const verbOf = (tool: PaletteTool) => tool.title ?? ToolCatalog.title({ ...tool, operation: tool.operation.split('.').slice(1).join('.') || tool.operation })

/**
 * A focused row's actions as palette rows (`row-actions.ts`): each opens its operation's form, where the shell's reseed
 * keeps the row so the form fills its id. The first two carry the keys that run them from the list.
 */
const objectRows = (input: { readonly kind: RowKind; readonly object: RowObject; readonly tools: ReadonlyArray<PaletteTool> }): ReadonlyArray<PaletteRow> => {
  const byOperation = new Map(input.tools.map(tool => [tool.operation, tool]))
  return rowActions({ kind: input.kind, tools: input.tools }).flatMap((action, index) => {
    const tool = byOperation.get(action.operation)
    if (tool === undefined) return []
    return [
      {
        key: `object:${action.operation}`,
        label: verbOf(tool),
        description: toolDescription(tool),
        keywords: readableWords(action.operation),
        action: { _tag: 'OpenTool', operation: action.operation },
        group: objectHeading(input.kind, input.object),
        keys: objectKeys[index] ?? [],
      } satisfies PaletteRow,
    ]
  })
}

/** What the scopes' last read answered: the scopes on offer and their rows by scope id. */
export interface ScopedRows {
  readonly scopes: ReadonlyArray<PaletteScope>
  readonly rows: Record.ReadonlyRecord<string, ReadonlyArray<ScopeRow>>
}

const noScopes: ScopedRows = { scopes: [], rows: {} }

/** Everything's tab, and the commands-only one a typed `>` opens; any other tab is a scope's id. */
export const everything = ''
export const commandsOnly = '>'

/**
 * The palette's rows and keyboard order, as Linear's command menu orders them: the commands about the focused thread
 * first, then (at rest) each scope's recent rows (Recent threads, DSH's ⌘K) and the other actions; for a query the
 * actions fuzzy-ranked, every exposed operation it names, then the first rows each scope found. A scope's tab lists that
 * scope's rows alone; `>` lists the commands alone.
 */
export class PaletteRows {
  static readonly rows = (input: {
    readonly query: string
    readonly context: PaletteContext
    readonly tools?: ReadonlyArray<PaletteTool>
    /** The shell actions (`shell-actions.ts`), once their chunk is here. */
    readonly actions?: ReadonlyArray<ShellAction>
    /** The answers of the commands' row queries read at this open, by action name. */
    readonly queried?: Record.ReadonlyRecord<string, Schema.Json>
    /** The scopes' rows for this query (`palette-scopes.ts`). */
    readonly scoped?: ScopedRows
    /** The tab: `everything`, `commandsOnly` or a scope's id. */
    readonly scope?: string
    /** The focused row's actions (`objectRows`), when the palette opened on one. */
    readonly object?: ReadonlyArray<PaletteRow>
    /** What a scope's create made at this open (`PaletteAction.Capture`): its rows confirm and open each item. */
    readonly captured?: { readonly scope: string; readonly items: ReadonlyArray<Schema.Json> }
  }): ReadonlyArray<PaletteRow> => {
    const query = input.query.trim()
    const tab = input.scope ?? everything
    const scoped = input.scoped ?? noScopes
    const listed = (scope: PaletteScope, few: number) => {
      const rows = (scoped.rows[scope.id] ?? []).slice(0, few)
      return scopeRows(scope, rows, query === '' ? (scope.recent?.title ?? scope.title) : scope.title)
    }
    const chosen = scoped.scopes.find(scope => scope.id === tab)
    // A scope's tab lists its rows, then the row that creates from what is typed when no row answers it exactly.
    if (chosen !== undefined)
      return [...listed(chosen, Number.POSITIVE_INFINITY), ...createRows({ scope: chosen, query, group: chosen.title, listed: scoped.rows[chosen.id] ?? [] })]
    if (tab.startsWith('capture:')) {
      const scope = scoped.scopes.find(scope => capturePage(scope.id) === tab)
      return scope === undefined ? [] : columnRows(scope, query)
    }
    if (tab === everything && query === PaletteScopes.help) return prefixRows(scoped.scopes)
    const actionsOf = (page?: string) =>
      rankRows(actionRows({ actions: input.actions ?? [], query: { ...input.context, query: input.query }, queried: input.queried ?? {}, page }), query)
    const object = input.object ?? []
    if (tab === objectPage) return fuzzyRank(object, query, row => `${row.label} ${row.keywords}`)
    if (tab.startsWith('page:')) return actionsOf(tab)
    // ⌘K on a row: its curated actions (eight at most) lead Everything, as This thread leads, the query ranking them too.
    const leading = query === '' ? object : fuzzyRank(object, query, row => `${row.label} ${row.keywords}`)
    // A query earns a contextual row by its words, not by letters scattered over its label (owner round 28: "settings"
    // spelled across "this thread into its … integrate … ship" put Land first), and `rankRows` leads it only on a tie.
    const actions = actionsOf().filter(row => row.group !== groups.context || query === '' || wordsStart(query, `${row.label} ${row.keywords}`))
    // Operation forms live under `>` alone (owner round 28 #14): most operations ask for fields no picker fills, so
    // Everything, like Raycast's root search and Linear's menu, lists only commands that run with what is on screen, and
    // one row that opens the operations a query names, as VS Code's Quick Open keeps commands behind `>`.
    const tools = query === '' ? [] : rankTools(toolRows(input.tools ?? []), query, input.context.threadId !== '')
    if (tab === commandsOnly) return [...actions, ...tools]
    // A pasted id, or a link that carries one, names a row: it leads, once, as Linear's ⌘K jumps to a pasted issue; the
    // other tabs' rows that open the same target (the Messages hit of that thread) step aside.
    const linked = new Set([query, ...(URL.parse(query)?.searchParams.values() ?? [])])
    const namer = query === '' ? undefined : scoped.scopes.find(scope => (scoped.rows[scope.id] ?? []).some(row => linked.has(row.target)))
    const named = namer === undefined ? undefined : (scoped.rows[namer.id] ?? []).find(row => linked.has(row.target))
    if (namer !== undefined && named !== undefined) {
      const rest = scoped.scopes.flatMap(scope =>
        scopeRows(scope, (scoped.rows[scope.id] ?? []).filter(row => row.target !== named.target).slice(0, everythingPerScope), scope.title),
      )
      return [...scopeRows(namer, [named], namer.title), ...leading, ...actions, ...tools, ...rest]
    }
    const scopes = scoped.scopes.flatMap(scope => listed(scope, everythingPerScope))
    const capturedScope = input.captured === undefined ? undefined : scoped.scopes.find(scope => scope.id === input.captured?.scope)
    const capturedRows = capturedScope === undefined || input.captured === undefined ? [] : madeRows(capturedScope, input.captured.items)
    if (query !== '') {
      // Every scope that can create from the typed text, when nothing already answers it: the last way out of a query no
      // row names, as Raycast's and Linear's palettes end with the create they offer.
      const known = [...actions, ...tools, ...scoped.scopes.flatMap(scope => scoped.rows[scope.id] ?? [])]
      const creates = scoped.scopes.flatMap(scope => createRows({ scope, query, group: scope.title, listed: known }))
      return [...leading, ...actions, ...captureActions(scoped.scopes, query), ...scopes, ...operationsRow(query, tools.length), ...creates]
    }
    const context = actions.filter(row => row.group === groups.context)
    return [...capturedRows, ...leading, ...context, ...scopes, ...actions.filter(row => row.group !== groups.context), ...captureActions(scoped.scopes, query)]
  }

  static readonly objectRows = objectRows

  static readonly objectHeading = objectHeading

  /** The key the next arrow press lands on, wrapping; empty when nothing is listed. */
  static readonly nextKey = (rows: ReadonlyArray<PaletteRow>, active: string, delta: number): string => {
    if (rows.length === 0) return ''
    const current = rows.findIndex(row => row.key === active)
    const index = current === -1 ? (delta > 0 ? 0 : rows.length - 1) : (current + delta + rows.length) % rows.length
    return rows[index]?.key ?? ''
  }
}
