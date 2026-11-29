import type { ThreadSearchHit } from '@maocode/threads/contracts'
import { Effect, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { css } from '../design/css.ts'
import { fuzzyRank } from '../fuzzy.ts'
import { overlayStyles } from './overlay-styles.ts'
import type { PaletteTool } from './palette-tools.ts'
import type { PaletteQuery, ShellAction } from '../shell-actions.ts'

let loadedActions: ReadonlyArray<ShellAction> | undefined

/**
 * Fetches the shell actions once (`shell-actions.ts`, a lazy chunk shared with the WebMCP glue): the shell asks right
 * after boot, so the palette's rows are here before the first ⌘K without their Schemas and texts in the entry.
 */
export const loadShellActions: Effect.Effect<ReadonlyArray<ShellAction>> = Effect.suspend(() =>
  loadedActions === undefined
    ? Effect.promise(() => import('../shell-actions.ts')).pipe(
        Effect.map(chunk => chunk.pageActions),
        Effect.tap(actions => Effect.sync(() => (loadedActions = actions))),
      )
    : Effect.succeed(loadedActions),
)

/** The shell actions if they arrived already. */
export const loadedShellActions = (): ReadonlyArray<ShellAction> | undefined => loadedActions

/** Every action a palette row or a page action runs: shell transitions, the picker, and the kernel writes the shell answers. */
export const PaletteAction = Schema.Union([
  Schema.TaggedStruct('NewThread', {}),
  Schema.TaggedStruct('SwitchThread', { threadId: Schema.String, title: Schema.String }),
  /** Settings › Profile: the active profile, where it came from, the others to switch to. */
  Schema.TaggedStruct('OpenProfiles', {}),
  Schema.TaggedStruct('ChangeModel', {}),
  // `correlationId`: the WebMCP call that asked (`webmcp:page.<name>:<n>`), carried by the kernel call.
  Schema.TaggedStruct('Approve', { runId: Schema.String, approval: Schema.String, correlationId: Schema.optionalKey(Schema.String) }),
  Schema.TaggedStruct('Reject', { runId: Schema.String, approval: Schema.String, correlationId: Schema.optionalKey(Schema.String) }),
  Schema.TaggedStruct('Interrupt', { runId: Schema.String, correlationId: Schema.optionalKey(Schema.String) }),
  Schema.TaggedStruct('ResumeBudget', { budgetId: Schema.String, correlationId: Schema.optionalKey(Schema.String) }),
  /** An exposed operation from `tools.list`: opens its form. */
  Schema.TaggedStruct('OpenTool', { operation: Schema.String }),
  /** Calls the exposed operation with the input its form stands for. */
  Schema.TaggedStruct('RunTool', { operation: Schema.String, input: Schema.Json }),
  /** A shell action (`shell-actions.ts`, the same declaration WebMCP registers as `page.<name>`) with its input. */
  Schema.TaggedStruct('Page', { name: Schema.String, input: Schema.Json }),
])
export type PaletteAction = typeof PaletteAction.Type

/**
 * The shell's side of the palette: whether it is open, and what a command seeded the next open with. Its query, rows,
 * hits and forms belong to the Effect UI body (`palette-component.ts`); `revision` remounts that body when a command
 * reseeds an open palette (a typed query, a tool's form, a refusal to show).
 */
export const PaletteState = Schema.Struct({
  open: Schema.Boolean,
  query: Schema.String,
  tool: Schema.String,
  error: Schema.String,
  revision: Schema.Int,
})
export type PaletteState = typeof PaletteState.Type

export const paletteInitial: PaletteState = { open: false, query: '', tool: '', error: '', revision: 0 }

/** What the shell reads for the palette's rows: the thread it acts on and what that thread can do now. */
export const PaletteContext = Schema.Struct({
  threadId: Schema.String,
  runId: Schema.String,
  busy: Schema.Boolean,
  pendingApproval: Schema.NullOr(Schema.Struct({ runId: Schema.String, approval: Schema.String })),
  /** The thread's review waiting for a decision. */
  pendingReview: Schema.NullOr(Schema.Struct({ reviewId: Schema.String })),
  /** Budgets holding runs (paused or refused), with how many. */
  heldBudgets: Schema.Array(Schema.Struct({ budgetId: Schema.String, runs: Schema.Number })),
  /** A thread tab (or the new-thread page) with its message box is focused. */
  composerOpen: Schema.Boolean,
  /** Its message box holds text or files to send. */
  canSend: Schema.Boolean,
  /** It takes another file now (no turn running, under the file limit). */
  canAttach: Schema.Boolean,
  /** Panel kinds currently contributed by plugins. */
  pluginPanels: Schema.Array(Schema.String),
})
export type PaletteContext = typeof PaletteContext.Type

export interface PaletteRow {
  readonly key: string
  readonly label: string
  readonly description: string
  readonly keywords: string
  readonly action: PaletteAction
}

const wordsStart = (query: string, text: string) => {
  const words = text.toLowerCase().split(/[^a-z0-9]+/u)
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(part => part !== '')
    .every(part => words.some(word => word.startsWith(part)))
}

/**
 * The shell actions' rows for this context. A row marked `onQuery` (the theme switch, the profile picker) is listed
 * only for a query whose every word starts one of its own ("dark", "theme", "profile"): a subsequence would offer
 * "Theme: follow the system" for most queries, and the resting list stays short.
 */
const actionRows = (actions: ReadonlyArray<ShellAction>, query: PaletteQuery): ReadonlyArray<PaletteRow> =>
  actions.flatMap(action =>
    action
      .palette(query)
      .filter(entry => entry.onQuery !== true || (query.query.trim() !== '' && wordsStart(query.query.trim(), `${entry.label} ${entry.keywords}`)))
      .map(entry => ({
        key: `action:${action.name}${entry.key === undefined ? '' : `:${entry.key}`}`,
        label: entry.label,
        description: entry.description ?? '',
        keywords: entry.keywords,
        action: { _tag: 'Page', name: action.name, input: entry.input },
      })),
  )

const readableWords = (id: string) => id.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/[._-]+/gu, ' ')
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

const toolTitle = (operation: string) =>
  operation
    .split('.')
    .map(part => capitalize(readableWords(part)))
    .join(': ')

const toolDescription = (tool: PaletteTool): string => {
  if (tool.description === tool.operation) return ''
  const first = tool.description.split(/(?<=\.)\s+|\bRuns only when\b/iu)[0]?.trim() ?? ''
  return first.length <= 120 ? first : `${first.slice(0, 117).replace(/\s+\S*$/u, '')}…`
}

const toolRows = (tools: ReadonlyArray<PaletteTool>): ReadonlyArray<PaletteRow> =>
  tools.map(tool => ({
    key: `tool:${tool.operation}`,
    label: tool.title ?? toolTitle(tool.operation),
    description: toolDescription(tool),
    keywords: readableWords(tool.operation),
    action: { _tag: 'OpenTool', operation: tool.operation },
  }))

/**
 * The tools a query names: a word of the query starts a word of the row's label or of its operation id, the id it
 * matches exactly first. A description is a fallback for a word no label starts, not a way in for every row: the
 * subsequence match that fills the mention surfaces lists every operation that spells a query out letter by letter.
 */
const rankTools = (rows: ReadonlyArray<PaletteRow>, query: string, inThread: boolean): ReadonlyArray<PaletteRow> => {
  const normalized = readableWords(query).toLowerCase()
  const rank = (row: PaletteRow) => {
    if (row.keywords.toLowerCase() === normalized) return 3
    if (!wordsStart(normalized, `${row.label} ${row.keywords}`)) return 0
    return inThread && row.key.startsWith('tool:threads.') ? 2 : 1
  }
  const named = rows.filter(row => wordsStart(normalized, `${row.label} ${row.keywords}`))
  if (named.length > 0) return [...named].sort((left, right) => rank(right) - rank(left))
  return rows.filter(row => wordsStart(normalized, row.description))
}

const threadRows = (hits: ReadonlyArray<ThreadSearchHit>): ReadonlyArray<PaletteRow> =>
  hits.map(hit => ({
    key: `thread:${hit.thread.id}`,
    label: hit.thread.title,
    description: hit.snippet,
    keywords: '',
    action: { _tag: 'Page', name: 'thread.open', input: { threadId: hit.thread.id, title: hit.thread.title } },
  }))

/** The palette's rows and keyboard order: its actions, fuzzy-ranked, then the threads `threads.search` found. */
export class Palette {
  /**
   * What the palette lists for a query. A thread row only exists while there is a query, so the resting palette stays a
   * short list of actions.
   */
  static rows(input: {
    readonly query: string
    readonly hits: ReadonlyArray<ThreadSearchHit>
    readonly context: PaletteContext
    readonly tools?: ReadonlyArray<PaletteTool>
    /** The shell actions (`shell-actions.ts`), once their chunk is here. */
    readonly actions?: ReadonlyArray<ShellAction>
  }): ReadonlyArray<PaletteRow> {
    const query = input.query.trim()
    const actions = fuzzyRank(actionRows(input.actions ?? [], { ...input.context, query: input.query }), query, row => `${row.label} ${row.keywords}`)
    if (query === '') return actions
    // The curated actions stay on top; every exposed operation follows, then the threads.
    const tools = rankTools(toolRows(input.tools ?? []), query, input.context.threadId !== '')
    return [...actions, ...tools, ...threadRows(input.hits)]
  }

  /** Opens the palette, or reseeds the open one: a new revision is a fresh body with this seed. */
  static seeded(state: PaletteState, seed: { readonly query?: string; readonly tool?: string; readonly error?: string }): PaletteState {
    return { open: true, query: seed.query ?? '', tool: seed.tool ?? '', error: seed.error ?? '', revision: state.revision + 1 }
  }

  /** The key the next arrow press lands on, wrapping; empty when nothing is listed. */
  static nextKey(rows: ReadonlyArray<PaletteRow>, active: string, delta: number): string {
    if (rows.length === 0) return ''
    const current = rows.findIndex(row => row.key === active)
    const index = current === -1 ? (delta > 0 ? 0 : rows.length - 1) : (current + delta + rows.length) % rows.length
    return rows[index]?.key ?? ''
  }
}

export interface PaletteViewOptions<Message> {
  readonly model: PaletteState
  /** The Effect UI body's host (`palette-component.ts`), keyed by the model's revision so a reseed mounts afresh. */
  readonly body: Html
  readonly onClose: Message
  /** Plugin controls (`palette.actions`), drawn under the rows by the shell; omitted when nothing is contributed. */
  readonly pluginActions?: Html
}

const styles = {
  panel: css.class({
    position: 'absolute',
    top: '11dvh',
    left: '50%',
    display: 'flex',
    flexDirection: 'column',
    width: 'min(560px, calc(100vw - 32px))',
    maxHeight: 'min(440px, calc(100dvh - 120px))',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'palette',
    transform: 'translateX(-50%)',
    phone: { top: '8px', right: '8px', left: '8px', width: 'auto', maxHeight: '82dvh', transform: 'none' },
  }),
}

/** The palette's frame, drawn by the shell: the backdrop, the dialog, the body's host and the plugin slot under it. */
export const paletteView = <Message>(options: PaletteViewOptions<Message>, h: HtmlBuilder<Message>): Html => {
  if (!options.model.open) return h.div([h.Hidden(true)], [])
  return h.div(
    [h.Id('palette-layer'), h.Class(overlayStyles.layer)],
    [
      h.div([h.Class(overlayStyles.dimmedBackdrop), h.AriaHidden(true), h.OnClick(options.onClose)], []),
      h.div([h.Id('palette'), h.Class(styles.panel), h.Role('dialog'), h.AriaLabel('Commands')], [options.body, options.pluginActions ?? null]),
    ],
  )
}
