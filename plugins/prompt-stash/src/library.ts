import { Clock, Effect, Ref, Schema, Semaphore } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  maxPromptTextLength,
  maxPromptTitleLength,
  PromptContent as PromptContentSchema,
  type PromptContent,
  PromptInputInvalid,
  type PromptLibrary,
  type PromptMutation,
  type PromptStorageFailure,
  type SavedPrompt,
} from './contracts.ts'
import { matchesPromptSearch, searchablePromptValue } from './search.ts'
import { makeStore } from './store.ts'

/** Ported from `@dshfiles/prompt-stash` `src/library.ts` (MIT): the labels, order and bounds of the shared library. */

interface State {
  readonly revision: number
  readonly records: ReadonlyMap<string, SavedPrompt>
}

const libraryOf = (state: State): PromptLibrary => ({ revision: state.revision, prompts: [...orderPrompts(state.records.values())] })

/** Newest edit first; equally recent prompts fall back to their id, so a list is stable across reads. */
const orderPrompts = (prompts: Iterable<SavedPrompt>): ReadonlyArray<SavedPrompt> =>
  [...prompts].sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))

/** The first line of the body labels a prompt saved without a title; an empty body still needs a label. */
const defaultPromptTitle = (text: string): string => {
  const firstLine = text.split(/\r?\n/, 1)[0]?.trim() ?? ''
  const title = firstLine.length === 0 ? 'Saved prompt' : firstLine
  return title.length > maxPromptTitleLength ? `${title.slice(0, maxPromptTitleLength - 1)}…` : title
}

const charactersOf = (prompts: Iterable<SavedPrompt>): number => {
  let total = 0
  for (const prompt of prompts) total += prompt.title.length + prompt.text.length
  return total
}

const describeInvalid = (error: { readonly message: string }) =>
  new PromptInputInvalid({
    message: `the prompt does not satisfy its contract: ${error.message}`,
    hint: `send a non-empty body of at most ${maxPromptTextLength} characters and a title of at most ${maxPromptTitleLength}; omit the title to label the prompt from its first line`,
  })

/**
 * The shared prompt library: an in-memory snapshot backed by this plugin's SQLite table. Reads are a snapshot of the
 * current revision; writes are serialized, and a write that the library refuses leaves both the table and the snapshot
 * untouched. The revision is monotone across restarts: it starts at the newest of the stored revision, the newest
 * stored edit and the current time, and an applied write increments it.
 */
export const makeLibrary = (options: {
  readonly sql: SqlClient.SqlClient
  readonly bounds: { readonly maxPrompts: number; readonly maxLibraryCharacters: number }
}) =>
  Effect.gen(function* () {
    const store = makeStore(options.sql)
    const stored = yield* store.load()
    const storedRevision = yield* store.revision()
    const startedAt = yield* Clock.currentTimeMillis
    const state = yield* Ref.make<State>({
      revision: Math.max(startedAt, storedRevision ?? 0, ...stored.map(prompt => prompt.updatedAt)),
      records: new Map(stored.map(prompt => [prompt.id, prompt])),
    })
    const writes = yield* Semaphore.make(1)

    const list = (input: { readonly search?: string | undefined; readonly limit?: number | undefined }): Effect.Effect<PromptLibrary> =>
      Effect.map(Ref.get(state), current => {
        const search = input.search
        const ordered = orderPrompts(current.records.values())
        const prompts =
          search === undefined || search.trim().length === 0
            ? ordered
            : ordered.filter(prompt => matchesPromptSearch({ value: searchablePromptValue(prompt), search }))
        return { revision: current.revision, prompts: input.limit === undefined ? [...prompts] : prompts.slice(0, input.limit) }
      })

    const save = (input: {
      readonly id?: string | undefined
      readonly title?: string | undefined
      readonly text: string
      readonly expectedRevision: string | null
    }): Effect.Effect<PromptMutation, PromptInputInvalid | PromptStorageFailure> =>
      writes.withPermit(
        Effect.gen(function* () {
          const current = yield* Ref.get(state)
          const existing = input.id === undefined ? undefined : current.records.get(input.id)
          const content = yield* Schema.decodeUnknownEffect(PromptContentSchema)({
            title: input.title ?? existing?.title ?? defaultPromptTitle(input.text),
            text: input.text,
          } satisfies PromptContent).pipe(Effect.mapError(describeInvalid))
          const conflict = input.expectedRevision === null ? existing !== undefined : existing === undefined || existing.revision !== input.expectedRevision
          if (conflict) return { kind: 'conflict' as const, ...libraryOf(current) }
          if (existing === undefined && current.records.size >= options.bounds.maxPrompts) return { kind: 'limit' as const, ...libraryOf(current) }
          const candidate: SavedPrompt = {
            id: existing?.id ?? input.id ?? crypto.randomUUID(),
            revision: crypto.randomUUID(),
            title: content.title,
            text: content.text,
            updatedAt: yield* Clock.currentTimeMillis,
          }
          const kept = charactersOf(current.records.values()) - (existing === undefined ? 0 : existing.title.length + existing.text.length)
          if (kept + candidate.title.length + candidate.text.length > options.bounds.maxLibraryCharacters)
            return { kind: 'limit' as const, ...libraryOf(current) }
          const revision = Math.max(current.revision + 1, candidate.updatedAt)
          yield* store.save(candidate, revision)
          const next: State = { revision, records: new Map(current.records).set(candidate.id, candidate) }
          yield* Ref.set(state, next)
          return { kind: 'applied' as const, ...libraryOf(next) }
        }),
      )

    const remove = (input: { readonly id: string; readonly expectedRevision: string }): Effect.Effect<PromptMutation, PromptStorageFailure> =>
      writes.withPermit(
        Effect.gen(function* () {
          const current = yield* Ref.get(state)
          const existing = current.records.get(input.id)
          if (existing === undefined || existing.revision !== input.expectedRevision) return { kind: 'conflict' as const, ...libraryOf(current) }
          const at = yield* Clock.currentTimeMillis
          const revision = Math.max(current.revision + 1, at)
          yield* store.remove(input.id, revision)
          const records = new Map(current.records)
          records.delete(input.id)
          const next: State = { revision, records }
          yield* Ref.set(state, next)
          return { kind: 'applied' as const, ...libraryOf(next) }
        }),
      )

    return { list, save, remove }
  })
