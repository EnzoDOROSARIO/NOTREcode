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
 * A draft that starts with `/` (DSH's slash menu) lists the installation's skills instead (`skills.list`): a pick writes
 * `/<name> `, which loads that skill into the turn the message starts (the skills plugin's `slash.ts`).
 */
import { agentsList } from '@maocode/agent-loop/contracts'
import { Mentions, mentionKinds } from '@maocode/runtime-contracts/mention-tokens'
import { threadsList } from '@maocode/threads/contracts'
import { skillsList } from '@maocode/skills/contracts'
import { fsMentions } from '@maocode/tools-core/contracts'
import { Effect } from 'effect'
import { describeError } from '../errors.ts'
import { fuzzyRank } from '../fuzzy.ts'
import { KernelClient } from '../kernel-client.ts'

/** The kinds a row names, in the order the list offers them. */
type MentionKind = (typeof mentionKinds)[number]

/** A row is a mention, or a skill the slash menu offers. */
type RowKind = MentionKind | 'skill'

/** What a draft that is only `/` and a name asks the slash menu for (`/rev` → `rev`); `null` for any other draft. */
const slashQueryOf = (draft: string): string | null => /^\/([\w.-]*)$/u.exec(draft)?.[1] ?? null

/** What the list completes for a draft: `/` and the name typed for the slash menu, the mention being typed otherwise. */
const queryOf = (draft: string): string | null => {
  const slash = slashQueryOf(draft)
  return slash === null ? Mentions.queryOf(draft) : `/${slash}`
}

/** One row of the `@` list: what it draws and what its token points at. */
export interface MentionRow {
  /** Stable across reloads: the kind and the target name the row. */
  readonly key: string
  readonly kind: RowKind
  /** What the menu draws: the path, the title, the agent id. */
  readonly label: string
  /** The row's second line: the file's directory, or what the thread or agent is. */
  readonly detail: string
  /** What the inserted token points at. */
  readonly target: string
}

/** Rows per kind: a menu, not a listing; `fs.mentions` ranks the files itself. */
const perKind = 6

/** Rows the menu draws at once, past which the list scrolls. */
const maxRows = 14

/** The kind a typed `file:` prefix names, so `@thread:` lists threads and nothing else. */
const typedKind = (query: string): MentionKind | null => {
  const named = /^(file|thread|agent):/u.exec(query)?.[1]
  return mentionKinds.find(kind => kind === named) ?? null
}

/** What each source answers with, before ranking: the files and threads come ranked, the agents by id. */
interface MentionSources {
  readonly query: string
  readonly threadId: string
  readonly files: ReadonlyArray<string>
  readonly threads: ReadonlyArray<{ readonly id: string; readonly title: string }>
  readonly agents: ReadonlyArray<{ readonly id: string; readonly description: string }>
}

/**
 * The rows for what was typed after the `@`: `@file:` (or a bare `@`) offers files, `@thread:` threads, `@agent:`
 * agents, and a bare `@` offers the three in that order. A typed target that matches nothing still yields an empty list,
 * so the menu can say so instead of showing rows the person did not ask for.
 */
const rank = (input: MentionSources): ReadonlyArray<MentionRow> => {
  const kind = typedKind(input.query)
  const typed = Mentions.targetOf(input.query).trim()
  const fileRows = fuzzyRank(input.files, typed, path => path)
    .slice(0, perKind)
    .map((file): MentionRow => ({
      key: `mention:file:${file}`,
      kind: 'file',
      label: file,
      detail: file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : 'workspace root',
      target: file,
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
            label: thread.title === '' ? thread.id : thread.title,
            detail: 'thread',
            target: thread.id,
          }))
  const agentRows = fuzzyRank(input.agents, typed, agent => `${agent.id} ${agent.description}`)
    .slice(0, perKind)
    .map((agent): MentionRow => ({
      key: `mention:agent:${agent.id}`,
      kind: 'agent',
      label: agent.id,
      detail: agent.description === '' ? 'agent' : agent.description,
      target: agent.id,
    }))
  const byKind = { file: fileRows, thread: threadRows, agent: agentRows } satisfies Readonly<Record<MentionKind, ReadonlyArray<MentionRow>>>
  const offered = kind === null ? [...fileRows, ...threadRows, ...agentRows] : byKind[kind]
  return offered.slice(0, maxRows)
}

/** The draft with the mention being typed replaced by the picked token and a space after it; a skill is the whole `/name `. */
const insert = (input: { readonly draft: string; readonly kind: RowKind; readonly target: string }): string =>
  input.kind === 'skill' ? `/${input.target} ` : Mentions.replace({ text: input.draft, mention: { kind: input.kind, target: input.target }, tail: ' ' })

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
const load = Effect.fn('mentions load')(function* (input: { readonly draft: string; readonly threadId: string }) {
  const slash = slashQueryOf(input.draft)
  if (slash !== null) {
    const client = yield* KernelClient
    const notes: Array<string> = []
    const skills = yield* listed('skills', notes, client.invoke(skillsList, {}))
    const rows = fuzzyRank(skills ?? [], slash, skill => `${skill.name} ${skill.description}`)
      .slice(0, maxRows)
      .map((skill): MentionRow => ({ key: `skill:${skill.name}`, kind: 'skill', label: `/${skill.name}`, detail: skill.description, target: skill.name }))
    return { query: `/${slash}`, rows, error: notes.join(' · ') }
  }
  const query = Mentions.queryOf(input.draft)
  if (query === null) return { query: null, rows: [], error: '' }
  const kind = typedKind(query)
  const typed = Mentions.targetOf(query).trim()
  const client = yield* KernelClient
  const notes: Array<string> = []
  const [files, threads, agents] = yield* Effect.all(
    [
      input.threadId === '' || (kind !== null && kind !== 'file')
        ? Effect.succeed(null)
        : listed('files', notes, client.invoke(fsMentions, { query: typed, limit: perKind }).pipe(Effect.map(found => found.paths))),
      input.threadId === '' || (kind !== null && kind !== 'thread')
        ? Effect.succeed(null)
        : listed('threads', notes, client.invoke(threadsList, { limit: 100 }).pipe(Effect.map(found => found.threads))),
      kind !== null && kind !== 'agent'
        ? Effect.succeed(null)
        : listed(
            'agents',
            notes,
            client.invoke(agentsList, {}).pipe(Effect.map(found => found.map(agent => ({ id: agent.id, description: agent.description })))),
          ),
    ],
    { concurrency: 3 },
  )
  const rows = rank({ query, threadId: input.threadId, files: files ?? [], threads: threads ?? [], agents: agents ?? [] })
  return { query, rows, error: notes.join(' · ') }
})

/** What the composer's `@` offers, what a pick inserts, and the read that fills it. */
export class MentionRows {
  static readonly rank = rank
  static readonly insert = insert
  static readonly load = load
  static readonly queryOf = queryOf
}
