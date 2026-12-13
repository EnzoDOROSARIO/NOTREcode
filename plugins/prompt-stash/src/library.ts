import { Clock, Effect, Schema } from 'effect'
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
import { makeStore, type PromptSnapshot } from './store.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/** Ported from `@dshfiles/prompt-stash` `src/library.ts` (MIT): the labels, order and bounds of the shared library. */

/** Newest edit first; equally recent prompts fall back to their id, so a list is stable across reads. */
const orderPrompts = (prompts: Iterable<SavedPrompt>): ReadonlyArray<SavedPrompt> =>
  [...prompts].sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))

const libraryOf = (revision: number, prompts: Iterable<SavedPrompt>): PromptLibrary => ({
  revision,
  prompts: [...orderPrompts(prompts)],
})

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

/** A library nothing has written yet reports its newest stored edit, so a reader never mistakes it for a stale one. */
const revisionOf = (snapshot: PromptSnapshot): number => snapshot.revision ?? Math.max(0, ...snapshot.prompts.map(prompt => prompt.updatedAt))

/**
 * The revision an applied write takes: one past the stored library revision, and never below the clock, so the revision
 * a reader saw as the current time never comes back lower after a write.
 */
const nextRevision = (snapshot: PromptSnapshot, at: number): number =>
  Math.max((snapshot.revision ?? Math.max(at, ...snapshot.prompts.map(prompt => prompt.updatedAt))) + 1, at)

const describeInvalid = (error: { readonly message: string }) =>
  new PromptInputInvalid({
    message: `the prompt does not satisfy its contract: ${error.message}`,
    hint: `send a non-empty body of at most ${maxPromptTextLength} characters and a title of at most ${maxPromptTitleLength}; omit the title to label the prompt from its first line`,
  })

/**
 * The shared prompt library: this plugin's SQLite table is the authority, and this process keeps no copy of it. Every
 * read is a stored snapshot, and every write reads the stored revision and rows inside one transaction, decides against
 * them, and writes in the same transaction, so two processes on one file cannot apply a decision made against a library
 * that has moved: the second one sees the first one's rows and returns `conflict` or `limit`. The revision is monotone
 * across processes and restarts: it starts at the newest of the stored revision, the newest stored edit and the current
 * time, and an applied write takes the next one.
 */
export const makeLibrary = (options: {
  readonly sql: SqlClient.SqlClient
  readonly bounds: { readonly maxPrompts: number; readonly maxLibraryCharacters: number }
}) =>
  Effect.sync(() => {
    const store = makeStore(options.sql)

    const list = (input: { readonly search?: string | undefined; readonly limit?: number | undefined }): Effect.Effect<PromptLibrary, PromptStorageFailure> =>
      Effect.map(store.snapshot(), snapshot => {
        const search = input.search
        const prompts =
          search === undefined || search.trim().length === 0
            ? snapshot.prompts
            : snapshot.prompts.filter(prompt => matchesPromptSearch({ value: searchablePromptValue(prompt), search }))
        return {
          revision: revisionOf(snapshot),
          prompts: input.limit === undefined ? [...prompts] : prompts.slice(0, input.limit),
        }
      })

    const save = (input: {
      readonly id?: string | undefined
      readonly title?: string | undefined
      readonly text: string
      readonly expectedRevision: string | null
    }): Effect.Effect<PromptMutation, PromptInputInvalid | PromptStorageFailure> =>
      store.compareAndWrite(snapshot =>
        Effect.gen(function* () {
          const existing = input.id === undefined ? undefined : snapshot.prompts.find(prompt => prompt.id === input.id)
          const content = yield* Schema.decodeUnknownEffect(PromptContentSchema)({
            title: input.title ?? existing?.title ?? defaultPromptTitle(input.text),
            text: input.text,
          } satisfies PromptContent).pipe(Effect.mapError(describeInvalid))
          const conflict = input.expectedRevision === null ? existing !== undefined : existing === undefined || existing.revision !== input.expectedRevision
          if (conflict) return { kind: 'conflict' as const, ...libraryOf(revisionOf(snapshot), snapshot.prompts) }
          if (existing === undefined && snapshot.prompts.length >= options.bounds.maxPrompts)
            return { kind: 'limit' as const, ...libraryOf(revisionOf(snapshot), snapshot.prompts) }
          const at = yield* Clock.currentTimeMillis
          const candidate: SavedPrompt = {
            id: existing?.id ?? input.id ?? WallClock.randomId(),
            revision: WallClock.randomId(),
            title: content.title,
            text: content.text,
            updatedAt: at,
          }
          const kept = charactersOf(snapshot.prompts) - (existing === undefined ? 0 : existing.title.length + existing.text.length)
          if (kept + candidate.title.length + candidate.text.length > options.bounds.maxLibraryCharacters)
            return { kind: 'limit' as const, ...libraryOf(revisionOf(snapshot), snapshot.prompts) }
          const revision = nextRevision(snapshot, at)
          yield* store.save(candidate, revision)

          return {
            kind: 'applied' as const,
            ...libraryOf(revision, [...snapshot.prompts.filter(prompt => prompt.id !== candidate.id), candidate]),
          }
        }),
      )

    const remove = (input: { readonly id: string; readonly expectedRevision: string }): Effect.Effect<PromptMutation, PromptStorageFailure> =>
      store.compareAndWrite(snapshot =>
        Effect.gen(function* () {
          const existing = snapshot.prompts.find(prompt => prompt.id === input.id)
          if (existing === undefined || existing.revision !== input.expectedRevision)
            return { kind: 'conflict' as const, ...libraryOf(revisionOf(snapshot), snapshot.prompts) }
          const revision = nextRevision(snapshot, yield* Clock.currentTimeMillis)
          yield* store.remove(input.id, revision)

          return {
            kind: 'applied' as const,
            ...libraryOf(
              revision,
              snapshot.prompts.filter(prompt => prompt.id !== input.id),
            ),
          }
        }),
      )

    return { list, save, remove }
  })
