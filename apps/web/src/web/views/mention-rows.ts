/**
 * What the thread composer's `@` completion offers, loaded with the composer's own chunk (`mention-composer.ts`, a lazy
 * island): the `MentionSource`s plugins contribute to `ui.contributions` (tools-core's files, threads, agent-loop's
 * agents, skills, backlog items, or any plugin's own kind), each one query the page calls and draws from the source's
 * templates. The page knows no source by name. Picking one inserts the typed token its plugin resolves
 * (`@maocode/runtime-contracts/mention-tokens`), never a pasted path: the message the person sent stays what they typed.
 *
 * Everything here works at the end of the draft, where the caret follows a person typing a mention. A mention typed in
 * the middle of a message is completed once the draft ends with it.
 *
 * A draft that starts with `/` (DSH's slash menu), or the composer's `+`, lists DSH's sections instead: This thread,
 * Commands and MCP servers (the `ComposerCommand`s plugins contribute to `ui.contributions`, and the page's own `/file`
 * and `/model`), then the installation's skills (`skills.list`). A command runs; a skill writes `/<name> `, which loads
 * that skill into the turn the message starts (the skills plugin's `slash.ts`).
 */
import { Mentions } from '@maocode/runtime-contracts/mention-tokens'
import { type ComposerCommand, type MentionSource, type UiContribution, uiContributions } from '@maocode/runtime-contracts/ui'
import { Clock, Effect, Schema } from 'effect'
import { describeError } from '../errors.ts'
import { Format } from '../format.ts'
import { fuzzyRank } from '../fuzzy.ts'
import { KernelClient } from '../kernel-client.ts'

/** A row is a mention (its source's kind), a folder the `@` list steps into, or a command or a skill the slash menu offers. */
type RowKind = string

/** What a command row runs: a page command, or an operation on the focused thread (`{threadId}` in its input). */
export type CommandRun = ComposerCommand['run']

/** What a draft that is only `/` and a name asks the slash menu for (`/rev` → `rev`); `null` for any other draft. */
const slashQueryOf = (draft: string): string | null => /^\/([\w.-]*)$/u.exec(draft)?.[1] ?? null

/** What the list completes for a draft: `/` and the name typed for the slash menu, the mention being typed otherwise. */
const queryOf = (draft: string): string | null => {
  const slash = slashQueryOf(draft)
  return slash === null ? Mentions.queryOf(draft) : `/${slash}`
}

/** One row of the menu: what it draws on its one line, where it sits, and what a pick does. */
export interface MentionRow {
  /** Stable across reloads: the kind and the target name the row. */
  readonly key: string
  readonly kind: RowKind
  /** The section head it sits under: `Commands`, `Skills`, `Threads and files`… */
  readonly group: string
  /** An `iconMasks` name, drawn before the label. */
  readonly icon: string
  /** What the menu draws first: the file's name, the title, the agent id, the command's title. */
  readonly label: string
  /** A command's `/handle`, muted after the label; `''` for the others. */
  readonly handle: string
  /** The muted rest of the line: the file's folder, the thread's project and age, what an agent or command does. */
  readonly detail: string
  /** What the inserted token points at. */
  readonly target: string
  /** The kind the inserted token names: the row's own, `file` under a folder, `''` for a command or a skill. */
  readonly token: string
  /** A command's run; `null` for a row that inserts a token. */
  readonly run: CommandRun | null
}

/** DSH's sections of the slash menu, in its order. */
const commandGroups = { thread: 'This thread', commands: 'Commands', mcp: 'MCP servers' } satisfies Readonly<Record<ComposerCommand['section'], string>>

/**
 * The page's own composer commands: the file picker and the model picker are the page's, not a plugin's (golden rule 12:
 * each is the page command the palette runs too).
 */
const pageCommands: ReadonlyArray<ComposerCommand> = [
  {
    _tag: 'ComposerCommand',
    plugin: 'web',
    id: 'web.file',
    slash: 'file',
    title: 'File',
    description: 'Attach files to the message',
    icon: 'attach',
    section: 'commands',
    run: { _tag: 'Page', command: 'page.composer.pickfiles', input: {} },
  },
  {
    _tag: 'ComposerCommand',
    plugin: 'web',
    id: 'web.model',
    slash: 'model',
    title: 'Model',
    description: 'Select the model for this conversation',
    icon: 'model',
    section: 'commands',
    run: { _tag: 'Page', command: 'page.picker.open', input: {} },
  },
]

/** Rows per kind: a menu, not a listing. */
const perKind = 6

/** Paths read to list a folder the person stepped into. */
const folderListing = 200

/** Rows the menu draws at once, past which the list scrolls. */
const maxRows = 24

/** One source and the rows its query answered. */
interface SourceRows {
  readonly source: MentionSource
  readonly rows: ReadonlyArray<Schema.Json>
}

/** What the list ranks: what was typed, the thread it is typed in, and each source's answer. */
interface MentionInput {
  readonly query: string
  readonly threadId: string
  readonly now: number
  readonly sources: ReadonlyArray<SourceRows>
}

const isRecord = (value: Schema.Json | undefined): value is { readonly [key: string]: Schema.Json } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The value a dotted path names in an answer, or undefined when the answer has none there. */
const fieldOf = (value: Schema.Json | undefined, path: string): Schema.Json | undefined =>
  path.split('.').reduce<Schema.Json | undefined>((current, key) => (isRecord(current) ? current[key] : undefined), value)

const textOf = (value: Schema.Json | undefined): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')

/** `~/dev/maocode`'s last two folders, as a row's muted caption names a project. */
const tail = (path: string) =>
  path
    .split('/')
    .filter(part => part !== '')
    .slice(-2)
    .join('/')

/** `in-progress` → `In progress`: an id read as words. */
const words = (id: string) => {
  const spaced = id.replace(/[-_]+/gu, ' ').trim()
  return `${spaced.slice(0, 1).toUpperCase()}${spaced.slice(1)}`
}

/** One template over one row, or `''` when a field it names is missing or empty. */
const fill = (template: string, row: Schema.Json, now: number): string => {
  let empty = false
  const filled = template.replace(/\{([A-Za-z0-9_.]+)(?:\|(ago|tail|words))?\}/gu, (_, path: string, format: string | undefined) => {
    const value = fieldOf(row, path)
    const text = format === 'ago' && typeof value === 'number' ? Format.relativeTime({ now, at: value }) : textOf(value)
    if (text === '') empty = true
    if (format === 'tail') return tail(text)
    return format === 'words' ? words(text) : text
  })
  return empty ? '' : filled
}

const filled = (templates: ReadonlyArray<string> | undefined, row: Schema.Json, now: number) =>
  (templates ?? []).map(template => fill(template, row, now)).filter(text => text !== '')

/**
 * The folders a list of paths holds under `inside` (`''`: the workspace), one level down: what DSH offers beside the
 * files, each one stepped into with ›.
 */
const foldersOf = (paths: ReadonlyArray<string>, inside: string) => [
  ...new Set(
    paths.flatMap(path => {
      if (!path.startsWith(inside)) return []
      const rest = path.slice(inside.length)
      const slash = rest.indexOf('/')
      return slash === -1 ? [] : [`${inside}${rest.slice(0, slash)}`]
    }),
  ),
]

/** `tooling/fleet-lead` → `fleet-lead/` under `tooling`: a folder row's name and its parent. */
const folderParts = (folder: string) => {
  const cut = folder.lastIndexOf('/')
  return { name: `${folder.slice(cut + 1)}/`, parent: cut === -1 ? '' : folder.slice(0, cut) }
}

/** The source kind a typed prefix names (`@thread:` or its alias `@t:`), or null for a bare `@` or a prefix no source has. */
const kindOf = (query: string, sources: ReadonlyArray<MentionSource>): string | null => {
  const named = Mentions.typedKind(query)
  return named === null ? null : (sources.find(source => source.kind === named || source.alias === named)?.kind ?? null)
}

/** A `paths` source's rows: the folders a person steps into, then the files; inside a folder, what it holds by name. */
const pathRows = (input: {
  readonly source: MentionSource
  readonly paths: ReadonlyArray<string>
  readonly typed: string
  readonly few: number
  readonly narrowed: boolean
}) => {
  const source = input.source
  const inside = input.narrowed && input.typed.endsWith('/') ? input.typed : null
  const paths = inside === null ? input.paths : input.paths.filter(path => path.startsWith(inside))
  const folders = inside === null ? fuzzyRank(foldersOf(paths, ''), input.typed, folder => folder).slice(0, Math.min(3, input.few)) : foldersOf(paths, inside)
  const folderRows = folders.slice(0, perKind).map((folder): MentionRow => {
    const parts = folderParts(folder)
    return {
      key: `mention:folder:${folder}`,
      kind: 'folder',
      group: source.title,
      icon: 'folder',
      label: parts.name,
      handle: '',
      detail: parts.parent,
      target: `${folder}/`,
      token: source.kind,
      run: null,
    }
  })
  const shown = inside === null ? fuzzyRank(paths, input.typed, path => path) : paths.filter(path => !path.slice(inside.length).includes('/'))
  const fileRows = shown.slice(0, perKind).map((path): MentionRow => ({
    key: `mention:${source.kind}:${path}`,
    kind: source.kind,
    group: source.title,
    icon: source.icon ?? 'file',
    label: path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path,
    handle: '',
    detail: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
    target: path,
    token: source.kind,
    run: null,
  }))
  return [...folderRows, ...fileRows]
}

/** A `rows` source's rows, drawn from its templates and ranked by their `search` words. */
const listRows = (input: {
  readonly source: MentionSource
  readonly rows: ReadonlyArray<Schema.Json>
  readonly typed: string
  readonly few: number
  readonly threadId: string
  readonly now: number
}) => {
  const source = input.source
  const drawn = input.rows.flatMap(row => {
    const target = textOf(fieldOf(row, source.target ?? ''))
    if (target === '') return []
    if (source.skip !== undefined && fieldOf(row, source.skip.field) === source.skip.equals) return []
    if (source.needsThread === true && target === input.threadId) return []
    const label = filled(source.label, row, input.now)[0] ?? target
    const search = filled(source.search, row, input.now).join(' ')
    return [
      {
        search: search === '' ? label : search,
        row: {
          key: `mention:${source.kind}:${target}`,
          kind: source.kind,
          group: source.title,
          icon: source.icon ?? 'dots',
          label,
          handle: filled(source.handle, row, input.now)[0] ?? '',
          detail: filled(source.detail, row, input.now).join(' · '),
          target,
          token: source.kind,
          run: null,
        } satisfies MentionRow,
      },
    ]
  })
  return fuzzyRank(drawn, input.typed, entry => entry.search)
    .slice(0, input.few)
    .map(entry => entry.row)
}

/**
 * The rows for what was typed after the `@`, in the sources' `rank` order: DSH's Skills, then Threads and files (threads,
 * the folders a person steps into, files), Agents and Backlog with the built-in sources. A prefix (`@t:`, `@f:`,
 * `@agent:`, `@b:`) narrows the list to its kind; a path target that ends in `/` lists that folder. A typed target that
 * matches nothing still yields an empty list, so the menu can say so instead of showing rows the person did not ask for.
 */
const rank = (input: MentionInput): ReadonlyArray<MentionRow> => {
  const kind = kindOf(
    input.query,
    input.sources.map(entry => entry.source),
  )
  // A prefix no source has (its plugin is off) lists nothing rather than every kind.
  if (kind === null && Mentions.typedKind(input.query) !== null) return []
  const typed = Mentions.targetOf(input.query).trim()
  const offered = [...input.sources]
    .filter(entry => kind === null || entry.source.kind === kind)
    .filter(entry => entry.source.needsThread !== true || input.threadId !== '')
    .toSorted((left, right) => left.source.rank - right.source.rank)
    .flatMap(entry => {
      const few = kind === null ? (entry.source.bare ?? perKind) : perKind
      return entry.source.layout === 'paths'
        ? pathRows({ source: entry.source, paths: entry.rows.filter(row => typeof row === 'string'), typed, few, narrowed: kind !== null })
        : listRows({ source: entry.source, rows: entry.rows, typed, few, threadId: input.threadId, now: input.now })
    })
  return offered.slice(0, maxRows)
}

/**
 * The draft a pick leaves: the mention being typed replaced by the token and a space after it; a skill is `/name ` before
 * whatever the draft held besides the slash query; a command clears its own `/query` and leaves the rest.
 */
const insert = (input: { readonly draft: string; readonly kind: RowKind; readonly token: string; readonly target: string }): string => {
  const rest = slashQueryOf(input.draft) === null ? input.draft : ''
  if (input.kind === 'command') return rest
  if (input.kind === 'slash') return `/${input.target} ${rest}`
  // A folder is stepped into, not picked: the mention stays open on it, so the list shows what it holds.
  if (input.kind === 'folder') return Mentions.replace({ text: input.draft, mention: { kind: input.token, target: input.target }, tail: '' })
  return Mentions.replace({ text: input.draft, mention: { kind: input.token, target: input.target }, tail: ' ' })
}

/**
 * The slash menu's rows for a query: the commands of each section in DSH's order, then the skills. A command that acts on
 * the thread is left out of a new thread's menu. `query` is what follows the `/`, `''` for the `+` menu.
 */
const commandRows = (input: {
  readonly query: string
  readonly threadId: string
  readonly commands: ReadonlyArray<ComposerCommand>
  readonly skills: ReadonlyArray<{ readonly name: string; readonly description: string }>
}): ReadonlyArray<MentionRow> => {
  const usable = input.commands.filter(command => input.threadId !== '' || command.needsThread !== true)
  const sections = (['thread', 'commands', 'mcp'] as const).flatMap(section =>
    fuzzyRank(
      usable.filter(command => command.section === section),
      input.query,
      // A command is found by what it is called: a word of its description would rank it above the skill typed.
      command => `${command.slash} ${command.title}`,
    ).map((command): MentionRow => ({
      key: `command:${command.id}`,
      kind: 'command',
      group: commandGroups[section],
      icon: command.icon ?? 'dots',
      label: command.title,
      handle: `/${command.slash}`,
      detail: command.description ?? '',
      target: command.id,
      token: '',
      run: command.run,
    })),
  )
  const skills = fuzzyRank(input.skills, input.query, skill => `${skill.name} ${skill.description}`).map((skill): MentionRow => ({
    key: `skill:${skill.name}`,
    kind: 'slash',
    group: 'Skills',
    icon: 'skill',
    label: skill.name,
    handle: '',
    detail: skill.description,
    target: skill.name,
    token: '',
    run: null,
  }))
  return [...sections, ...skills]
}

/**
 * Whether a failure says the source's plugin is off (its operation unregistered, or not exposed to this page): the list
 * leaves that section out, as DSH has no Backlog without its plugin, instead of reporting an error.
 */
const OffFailure = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('UnknownOperation') }),
  Schema.Struct({ _tag: Schema.Literals(['OperationDenied', 'UnknownOperation']) }),
])
const pluginOff = Schema.is(OffFailure)

/** One source, or the note saying it could not be listed: a failure names what failed, never an empty workspace. */
const listed = <Found>(
  name: string,
  notes: Array<string>,
  effect: Effect.Effect<Found, unknown, KernelClient>,
): Effect.Effect<Found | null, never, KernelClient> =>
  effect.pipe(
    Effect.catchIf(pluginOff, () => Effect.succeed(null)),
    Effect.match({
      onSuccess: (found: Found | null) => found,
      onFailure: error => {
        notes.push(`${name}: ${describeError(error)}`)
        return null
      },
    }),
  )

/** A source's `input` with `{query}`, `{threadId}` and `{limit}` filled. */
const inputOf = (template: Readonly<Record<string, Schema.Json>>, values: { readonly query: string; readonly threadId: string; readonly limit: number }) =>
  Object.fromEntries(
    Object.entries(template).map(([key, value]): [string, Schema.Json] => {
      if (value === '{limit}') return [key, values.limit]
      return [key, typeof value === 'string' ? value.replaceAll('{query}', values.query).replaceAll('{threadId}', values.threadId) : value]
    }),
  )

const sourcesOf = (entries: ReadonlyArray<UiContribution>) => entries.flatMap(entry => (entry._tag === 'MentionSource' ? [entry] : []))

/**
 * What the menu offers for a draft: `query: null` means the draft holds no mention being typed, so the menu closes. The
 * sources are independent, so they are read at once and each one's failure keeps its meaning.
 */
const load = Effect.fn('mentions load')(function* (input: { readonly draft: string; readonly threadId: string; readonly browse?: boolean }) {
  const client = yield* KernelClient
  const notes: Array<string> = []
  // The `+` menu asks for every command with no draft of its own; a draft of `/` and a name asks for the ones it names.
  const slash = input.browse === true ? '' : slashQueryOf(input.draft)
  if (slash !== null) {
    const contributions = yield* listed('commands', notes, client.invoke(uiContributions, {}))
    const skillSource = sourcesOf(contributions ?? []).find(source => source.kind === 'skill')
    const skills =
      skillSource === undefined
        ? []
        : yield* listed(
            'skills',
            notes,
            client.invokeById(skillSource.operation, inputOf(skillSource.input, { query: '', threadId: input.threadId, limit: perKind })),
          ).pipe(
            Effect.map(answer =>
              listOf(skillSource, answer)
                .flatMap(row => [{ name: textOf(fieldOf(row, skillSource.target ?? '')), description: filled(skillSource.detail, row, 0).join(' · ') }])
                .filter(skill => skill.name !== ''),
            ),
          )
    const commands = (contributions ?? []).flatMap(entry => (entry._tag === 'ComposerCommand' ? [entry] : []))
    const rows = commandRows({ query: slash, threadId: input.threadId, commands: [...pageCommands, ...commands], skills })
    return { query: input.browse === true ? '+' : `/${slash}`, rows, error: notes.join(' · ') }
  }
  const query = Mentions.queryOf(input.draft)
  if (query === null) return { query: null, rows: [], error: '' }
  const sources = sourcesOf((yield* listed('sources', notes, client.invoke(uiContributions, {}))) ?? [])
  const kind = kindOf(query, sources)
  const typed = Mentions.targetOf(query).trim()
  const wanted = sources.filter(source => (kind === null || source.kind === kind) && (source.needsThread !== true || input.threadId !== ''))
  const answers = yield* Effect.forEach(
    wanted,
    source => {
      // Inside a folder the walk is read under it, wide enough to name what it holds; otherwise the ranked best few.
      const limit = source.layout === 'paths' ? (kind !== null && typed.endsWith('/') ? folderListing : perKind * 3) : perKind
      return listed(
        source.title.toLowerCase(),
        notes,
        client.invokeById(source.operation, inputOf(source.input, { query: typed, threadId: input.threadId, limit })),
      ).pipe(Effect.map((answer): SourceRows => ({ source, rows: answer === null ? [] : listOf(source, answer) })))
    },
    { concurrency: 'unbounded' },
  )
  const now = yield* Clock.currentTimeMillis
  const rows = rank({ query, threadId: input.threadId, now, sources: answers })
  return { query, rows, error: notes.join(' · ') }
})

/** The rows a source's answer holds at its `list` path. */
const listOf = (source: MentionSource, answer: Schema.Json): ReadonlyArray<Schema.Json> => {
  const list = source.list === undefined ? answer : fieldOf(answer, source.list)
  return Array.isArray(list) ? list : []
}

/** What the composer's `@` offers, what a pick inserts, and the read that fills it. */
export class MentionRows {
  static readonly rank = rank
  static readonly insert = insert
  static readonly load = load
  static readonly queryOf = queryOf
  static readonly commandRows = commandRows
}
