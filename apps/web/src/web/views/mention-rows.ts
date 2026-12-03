/**
 * What the thread composer's `@` completion offers, loaded with the composer's own chunk (`mention-composer.ts`, a lazy
 * island): files in the thread's workspace (`fs.mentions`, the same .gitignore-aware walk as `fs.glob`, fuzzy-ranked
 * there), the installation's threads by title, and the agents a delegation can name (`agent.delegate`). Picking one
 * inserts the typed token the loop resolves (`@maocode/runtime-contracts/mention-tokens`), never a pasted path: the message the
 * person sent stays what they typed.
 *
 * Everything here works at the end of the draft, where the caret follows a person typing a mention. A mention typed in
 * the middle of a message is completed once the draft ends with it.
 *
 * A draft that starts with `/` (DSH's slash menu), or the composer's `+`, lists DSH's sections instead: This thread,
 * Commands and MCP servers (the `ComposerCommand`s plugins contribute to `ui.contributions`, and the page's own `/file`
 * and `/model`), then the installation's skills (`skills.list`). A command runs; a skill writes `/<name> `, which loads
 * that skill into the turn the message starts (the skills plugin's `slash.ts`).
 */
import { agentsList } from '@maocode/agent-loop/contracts'
import { backlogList } from '@maocode/backlog/contracts'
import { type MentionKind, Mentions } from '@maocode/runtime-contracts/mention-tokens'
import { type ComposerCommand, uiContributions } from '@maocode/runtime-contracts/ui'
import { threadsList } from '@maocode/threads/contracts'
import { skillsList } from '@maocode/skills/contracts'
import { fsMentions } from '@maocode/tools-core/contracts'
import { Clock, Effect, Schema } from 'effect'
import { describeError } from '../errors.ts'
import { Format } from '../format.ts'
import { fuzzyRank } from '../fuzzy.ts'
import { KernelClient } from '../kernel-client.ts'

/** The kinds a row names, in the order the list offers them. */

/** A row is a mention, a folder the `@` list steps into, or a command or a skill the slash menu offers. */
type RowKind = MentionKind | 'folder' | 'slash' | 'command'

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

/** Rows per kind: a menu, not a listing; `fs.mentions` ranks the files itself. */
const perKind = 6

/** Skills and backlog items a bare `@` offers, before a prefix narrows the list to them. */
const perKindBare = 3

/** Paths read to list a folder the person stepped into. */
const folderListing = 200

/** Rows the menu draws at once, past which the list scrolls. */
const maxRows = 24

/** The kind a typed prefix names (`@thread:`, `@t:`), so the list offers that kind and nothing else. */
const typedKind = Mentions.typedKind

/** What each source answers with, before ranking: the files and threads come ranked, the agents by id. */
interface MentionSources {
  readonly query: string
  readonly threadId: string
  readonly now: number
  readonly files: ReadonlyArray<string>
  readonly threads: ReadonlyArray<{ readonly id: string; readonly title: string; readonly project: string | null; readonly updatedAt: number }>
  readonly agents: ReadonlyArray<{ readonly id: string; readonly description: string }>
  readonly skills: ReadonlyArray<{ readonly name: string; readonly description: string }>
  readonly backlog: ReadonlyArray<{ readonly id: string; readonly title: string; readonly column: string }>
}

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

/** `~/dev/maocode`'s last two folders, as a row's muted caption names a project. */
const projectCaption = (project: string | null) =>
  project === null
    ? ''
    : project
        .split('/')
        .filter(part => part !== '')
        .slice(-2)
        .join('/')

/** The `@` list's shared head, as DSH titles its threads and files together. */
const threadsAndFiles = 'Threads and files'

/**
 * The rows for what was typed after the `@`, in DSH's sections: Skills, then Threads and files (threads, the folders a
 * person steps into, files), Agents and Backlog. A prefix (`@t:`, `@f:`, `@agent:`, `@skill:`, `@b:`) narrows the list
 * to its kind; a file target that ends in `/` lists that folder. A typed target that matches nothing still yields an
 * empty list, so the menu can say so instead of showing rows the person did not ask for.
 */
const rank = (input: MentionSources): ReadonlyArray<MentionRow> => {
  const kind = typedKind(input.query)
  const typed = Mentions.targetOf(input.query).trim()
  const few = kind === null ? perKindBare : perKind
  // Inside a folder (`@f:tooling/`): its own files and folders, by name, rather than the whole walk's fuzzy best.
  const inside = kind === 'file' && typed.endsWith('/') ? typed : null
  const files = inside === null ? input.files : input.files.filter(path => path.startsWith(inside))
  const folders = inside === null ? fuzzyRank(foldersOf(files, ''), typed, folder => folder).slice(0, perKindBare) : foldersOf(files, inside)
  const folderRows = folders.slice(0, perKind).map((folder): MentionRow => {
    const parts = folderParts(folder)
    return {
      key: `mention:folder:${folder}`,
      kind: 'folder',
      group: threadsAndFiles,
      icon: 'folder',
      label: parts.name,
      handle: '',
      detail: parts.parent,
      target: `${folder}/`,
      run: null,
    }
  })
  const shownFiles = inside === null ? fuzzyRank(files, typed, path => path) : files.filter(path => !path.slice(inside.length).includes('/'))
  const fileRows = shownFiles.slice(0, perKind).map((file): MentionRow => ({
    key: `mention:file:${file}`,
    kind: 'file',
    group: threadsAndFiles,
    icon: 'file',
    label: file.includes('/') ? file.slice(file.lastIndexOf('/') + 1) : file,
    handle: '',
    detail: file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '',
    target: file,
    run: null,
  }))
  const threadRows =
    input.threadId === ''
      ? []
      : fuzzyRank(
          input.threads.filter(thread => thread.id !== input.threadId),
          typed,
          thread => thread.title,
        )
          .slice(0, perKind)
          .map((thread): MentionRow => ({
            key: `mention:thread:${thread.id}`,
            kind: 'thread',
            group: threadsAndFiles,
            icon: 'chat',
            label: thread.title === '' ? thread.id : thread.title,
            handle: '',
            detail: [projectCaption(thread.project), Format.relativeTime({ now: input.now, at: thread.updatedAt })].filter(part => part !== '').join(' · '),
            target: thread.id,
            run: null,
          }))
  const agentRows = fuzzyRank(input.agents, typed, agent => `${agent.id} ${agent.description}`)
    .slice(0, perKind)
    .map((agent): MentionRow => ({
      key: `mention:agent:${agent.id}`,
      kind: 'agent',
      group: 'Agents',
      icon: 'bot',
      label: agent.id,
      handle: '',
      detail: agent.description,
      target: agent.id,
      run: null,
    }))
  const skillRows = fuzzyRank(input.skills, typed, skill => skill.name)
    .slice(0, few)
    .map((skill): MentionRow => ({
      key: `mention:skill:${skill.name}`,
      kind: 'skill',
      group: 'Skills',
      icon: 'skill',
      label: skill.name,
      handle: '',
      detail: skill.description,
      target: skill.name,
      run: null,
    }))
  const backlogRows = fuzzyRank(input.backlog, typed, item => `${item.id} ${item.title}`)
    .slice(0, few)
    .map((item): MentionRow => ({
      key: `mention:backlog:${item.id}`,
      kind: 'backlog',
      group: 'Backlog',
      icon: 'backlog',
      label: item.title,
      handle: `b:${item.id}`,
      detail: item.column,
      target: item.id,
      run: null,
    }))
  const byKind = {
    file: [...folderRows, ...fileRows],
    thread: threadRows,
    agent: agentRows,
    skill: skillRows,
    backlog: backlogRows,
  } satisfies Readonly<Record<MentionKind, ReadonlyArray<MentionRow>>>
  const offered = kind === null ? [...skillRows, ...threadRows, ...folderRows, ...fileRows, ...agentRows, ...backlogRows] : byKind[kind]
  return offered.slice(0, maxRows)
}

/**
 * The draft a pick leaves: the mention being typed replaced by the token and a space after it; a skill is `/name ` before
 * whatever the draft held besides the slash query; a command clears its own `/query` and leaves the rest.
 */
const insert = (input: { readonly draft: string; readonly kind: RowKind; readonly target: string }): string => {
  const rest = slashQueryOf(input.draft) === null ? input.draft : ''
  if (input.kind === 'command') return rest
  if (input.kind === 'slash') return `/${input.target} ${rest}`
  // A folder is stepped into, not picked: the mention stays open on it, so the list shows what it holds.
  if (input.kind === 'folder') return Mentions.replace({ text: input.draft, mention: { kind: 'file', target: input.target }, tail: '' })
  return Mentions.replace({ text: input.draft, mention: { kind: input.kind, target: input.target }, tail: ' ' })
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

/** A source a plugin may not offer: its section is empty when the plugin is off, and any other failure is a note. */
const optional = <Found>(name: string, notes: Array<string>, effect: Effect.Effect<Found, unknown, KernelClient>) =>
  listed(name, notes, effect.pipe(Effect.catchIf(pluginOff, () => Effect.succeed(null))))

/** One source, or the note saying it could not be listed: a failure names what failed, never an empty workspace. */
const listed = <Found>(
  name: string,
  notes: Array<string>,
  effect: Effect.Effect<Found, unknown, KernelClient>,
): Effect.Effect<Found | null, never, KernelClient> =>
  effect.pipe(
    Effect.match({
      onSuccess: (found: Found) => found,
      onFailure: error => {
        notes.push(`${name}: ${describeError(error)}`)
        return null
      },
    }),
  )

/**
 * What the menu offers for a draft: `query: null` means the draft holds no mention being typed, so the menu closes. The
 * three sources are independent, so they are read at once and each one's failure keeps its meaning.
 */
const load = Effect.fn('mentions load')(function* (input: { readonly draft: string; readonly threadId: string; readonly browse?: boolean }) {
  // The `+` menu asks for every command with no draft of its own; a draft of `/` and a name asks for the ones it names.
  const slash = input.browse === true ? '' : slashQueryOf(input.draft)
  if (slash !== null) {
    const client = yield* KernelClient
    const notes: Array<string> = []
    const [skills, contributed] = yield* Effect.all(
      [
        listed('skills', notes, client.invoke(skillsList, {})),
        listed(
          'commands',
          notes,
          client.invoke(uiContributions, {}).pipe(Effect.map(entries => entries.flatMap(entry => (entry._tag === 'ComposerCommand' ? [entry] : [])))),
        ),
      ],
      { concurrency: 2 },
    )
    const rows = commandRows({ query: slash, threadId: input.threadId, commands: [...pageCommands, ...(contributed ?? [])], skills: skills ?? [] })
    return { query: input.browse === true ? '+' : `/${slash}`, rows, error: notes.join(' · ') }
  }
  const query = Mentions.queryOf(input.draft)
  if (query === null) return { query: null, rows: [], error: '' }
  const kind = typedKind(query)
  const typed = Mentions.targetOf(query).trim()
  const client = yield* KernelClient
  const notes: Array<string> = []
  const wants = (wanted: MentionKind) => kind === null || kind === wanted
  // Inside a folder the walk is read under it, wide enough to name what it holds; otherwise the fuzzy best few.
  const inFolder = kind === 'file' && typed.endsWith('/')
  const [files, threads, agents, skills, backlog] = yield* Effect.all(
    [
      input.threadId === '' || !wants('file')
        ? Effect.succeed(null)
        : listed(
            'files',
            notes,
            client.invoke(fsMentions, { query: typed, limit: inFolder ? folderListing : perKind * 3 }).pipe(Effect.map(found => found.paths)),
          ),
      input.threadId === '' || !wants('thread')
        ? Effect.succeed(null)
        : listed('threads', notes, client.invoke(threadsList, { limit: 100 }).pipe(Effect.map(found => found.threads))),
      !wants('agent')
        ? Effect.succeed(null)
        : listed(
            'agents',
            notes,
            client.invoke(agentsList, {}).pipe(
              // An agent turned off in the Agents panel is left out: mentions do not reach it.
              Effect.map(found => found.filter(agent => agent.enabled !== false).map(agent => ({ id: agent.id, description: agent.description }))),
            ),
          ),
      !wants('skill') ? Effect.succeed(null) : optional('skills', notes, client.invoke(skillsList, {})),
      !wants('backlog')
        ? Effect.succeed(null)
        : optional(
            'backlog',
            notes,
            client.invoke(backlogList, { search: typed, limit: perKind }).pipe(
              Effect.map(board =>
                board.items.map(item => ({
                  id: item.id,
                  title: item.title,
                  column: board.columns.find(column => column.id === item.status)?.name ?? item.status,
                })),
              ),
            ),
          ),
    ],
    { concurrency: 5 },
  )
  const now = yield* Clock.currentTimeMillis
  const rows = rank({
    query,
    threadId: input.threadId,
    now,
    files: files ?? [],
    threads: threads ?? [],
    agents: agents ?? [],
    skills: skills ?? [],
    backlog: backlog ?? [],
  })
  return { query, rows, error: notes.join(' · ') }
})

/** What the composer's `@` offers, what a pick inserts, and the read that fills it. */
export class MentionRows {
  static readonly rank = rank
  static readonly insert = insert
  static readonly load = load
  static readonly queryOf = queryOf
  static readonly commandRows = commandRows
}
