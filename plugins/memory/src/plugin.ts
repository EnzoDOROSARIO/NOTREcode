import { contribute, CurrentInvocation, definePlugin } from '@maocode/kernel'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Note, memoryDigest, memoryForget, memoryList, memoryNote, memorySearch, MemoryConfirmRequired, operations } from './contracts.ts'
import { redactText } from './redaction.ts'
import { MemoryScoring } from './scoring.ts'
import { makeStore, migrations, prepareFullTextSearch } from './store.ts'

export interface MemoryOptions {
  /**
   * `auto` (default) indexes notes with SQLite FTS5 when the build has it and falls back to LIKE + simple scoring;
   * `like` always takes the fallback, which tests use to prove both paths behave the same way.
   */
  readonly search?: 'auto' | 'like'
  /** Extra literal secrets to redact on top of the ported credential shapes; short literals are ignored. */
  readonly redactLiterals?: ReadonlyArray<string>
}

const defaultLimit = 10
const defaultListLimit = 50
const defaultDigestLimit = 20
const defaultDigestBytes = 1_200

/** Candidate depth: score recency and kind boosts over more rows than the caller asked for, never fewer than 50. */
const candidateLimit = (limit: number): number => Math.max(50, limit * 5)

/**
 * Notes, ranked search and prompt-ready digests over SQLite. Setup needs the `SqlClient` the entry point provides and
 * applies this plugin's migrations; the note text is redacted before it is stored, so no read path can leak it.
 * FTS5 is used when the SQLite build provides it, and LIKE + simple scoring otherwise (recorded in `store.fullTextSearch`).
 */
export const memoryPlugin = (options: MemoryOptions = {}) =>
  definePlugin({
    id: 'memory',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'memory', migrations })
      const fullTextSearch = options.search === 'like' ? false : yield* prepareFullTextSearch(sql)
      const store = makeStore({ sql, fullTextSearch })
      const redactLiterals = options.redactLiterals ?? []

      const redactTags = (tags: ReadonlyArray<string>): { readonly tags: ReadonlyArray<string>; readonly count: number } =>
        tags.reduce<{ tags: Array<string>; count: number }>(
          (state, tag) => {
            const result = redactText(tag, redactLiterals)
            return {
              tags: state.tags.includes(result.text) ? state.tags : [...state.tags, result.text],
              count: state.count + result.count,
            }
          },
          { tags: [], count: 0 },
        )

      return [
        contribute(memoryNote).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const redacted = redactText(input.text, redactLiterals)
              const tags = redactTags(input.tags ?? [])
              const note: Note = {
                id: crypto.randomUUID(),
                scope: input.scope,
                kind: input.kind,
                text: redacted.text,
                tags: tags.tags,
                project: invocation.scope.project ?? null,
                thread: invocation.scope.thread ?? null,
                redactions: redacted.count + tags.count,
                createdAt: yield* Clock.currentTimeMillis,
              }
              return yield* store.insertNote({
                id: note.id,
                scope: note.scope,
                kind: note.kind,
                text: note.text,
                tags: note.tags,
                project: note.project,
                thread: note.thread,
                redactions: note.redactions,
                createdAt: note.createdAt,
              })
            }),
        }),

        contribute(memorySearch).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const limit = input.limit ?? defaultLimit
              const terms = MemoryScoring.queryTerms(input.query)
              if (terms.length === 0) return []
              const now = yield* Clock.currentTimeMillis
              if (store.fullTextSearch) {
                const match = MemoryScoring.ftsMatchExpression(terms)
                if (match === undefined) return []
                const candidates = yield* store.searchFullText({ match, scope: input.scope, limit: candidateLimit(limit) })
                return candidates
                  .map(({ note, rank }) => ({ note, score: MemoryScoring.rankNote({ note, now, matchScore: MemoryScoring.reciprocalRank(rank) }) }))
                  .sort(MemoryScoring.compareRanked)
                  .slice(0, limit)
              }
              const found = yield* store.searchLike({ terms, scope: input.scope, limit: candidateLimit(limit) })
              return found
                .map(note => ({ note, score: MemoryScoring.rankNote({ note, now, matchScore: MemoryScoring.likeMatchScore(note, terms) }) }))
                .filter(hit => hit.score > 0)
                .sort(MemoryScoring.compareRanked)
                .slice(0, limit)
            }),
        }),

        contribute(memoryList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            store.listNotes({
              scope: input.scope,
              kind: input.kind,
              project: input.project,
              limit: input.limit ?? defaultListLimit,
            }),
        }),

        contribute(memoryForget).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            input.confirm
              ? store.forgetNote(input.id)
              : Effect.fail(
                  new MemoryConfirmRequired({
                    id: input.id,
                    hint: 'memory.forget is permanent and changes nothing until `confirm: true` is passed; ask the user before confirming',
                  }),
                ),
        }),

        contribute(memoryDigest).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const project = input.project ?? invocation.scope.project
              const thread = input.thread ?? invocation.scope.thread
              const now = yield* Clock.currentTimeMillis
              const found = yield* store.digestNotes({ project, thread, limit: input.limit ?? defaultDigestLimit })
              const ranked = found
                .map(note => ({ note, score: MemoryScoring.rankNote({ note, now, matchScore: 1, project }) }))
                .sort(MemoryScoring.compareRanked)
                .map(hit => hit.note)
              return MemoryScoring.renderDigest({ notes: ranked, maxBytes: input.maxBytes ?? defaultDigestBytes })
            }),
        }),
      ]
    }),
  })
