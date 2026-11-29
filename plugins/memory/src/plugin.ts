import { contribute, CurrentInvocation, definePlugin, Kernel, type KernelShape } from '@maocode/kernel'
import { migrate } from '@maocode/storage'
import { Clock, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Note, type NoteScope, memoryDigest, memoryForget, memoryList, memoryNote, memorySearch, operations } from './contracts.ts'
import { redactText } from './redaction.ts'
import { MemoryScoring } from './scoring.ts'
import { makeStore, migrations, prepareFullTextSearch } from './store.ts'

export interface MemoryOptions {
  /**
   * `auto` (default) indexes notes with SQLite FTS5 when the build has it and falls back to LIKE + simple scoring;
   * `like` always takes the fallback, which tests use to prove both paths behave the same way.
   */
  readonly search?: 'auto' | 'like'
  /**
   * `off` (default) returns the retrieval order. `decide` asks a judge — the `decide.ask` seam, by operation id — whether
   * each of the top hits is relevant to the query, and puts the ones it passed first. A hit the judge abstains on keeps
   * retrieval order, and nothing is ever dropped. It spends one judge call per hit per search, so it stays off until a
   * measurement shows it pays.
   */
  readonly rerank?: 'off' | 'decide'
  /**
   * `off` (default) saves a note and suggests nothing. `decide` asks a judge — the same `decide.ask` seam, by operation
   * id — whether the new note contradicts and replaces each of the three closest older notes, and records the ones it
   * named as `supersedes` on the new note; `memory.list` and `memory.search` show them. Nothing is ever deleted for the
   * user: a person removes an old note with `memory.forget`. It spends up to three judge calls per note saved, so it
   * stays off until a measurement shows it pays.
   */
  readonly supersedeAdvice?: 'off' | 'decide'
  /** Extra literal secrets to redact on top of the ported credential shapes; short literals are ignored. */
  readonly redactLiterals?: ReadonlyArray<string>
}

const defaultLimit = 10
const defaultListLimit = 50
const defaultDigestLimit = 20
const defaultDigestBytes = 1_200

/** Candidate depth: score recency and kind boosts over more rows than the caller asked for, never fewer than 50. */
const candidateLimit = (limit: number): number => Math.max(50, limit * 5)

/** The judge seam, reached by id: this plugin depends on no decide package, only on the operation being loaded. */
const decideAsk = 'decide.ask'

/** Judge calls one search may make: the top ten hits, so a wide page never turns into a wide model bill. */
const rerankBudget = 10

/** Only the verdict matters here, and an answer in any other shape counts as an abstention, never a pass. */
const JudgeAnswer = Schema.Struct({ verdict: Schema.Literals(['pass', 'fail']) })
const decodeJudgeAnswer = Schema.decodeUnknownOption(JudgeAnswer)

/**
 * One relevance question, answered `true` only on an explicit pass. A missing judge, a refused or unreadable answer, a
 * timeout and an exhausted budget all abstain: the hit keeps the place retrieval gave it.
 */
const judgeRelevant = (kernel: KernelShape, query: string, note: Note) =>
  kernel
    .invokeEncoded(decideAsk, {
      question: MemoryScoring.rerankQuestion(query),
      criteria: MemoryScoring.rerankCriteria,
      evidence: MemoryScoring.rerankEvidence(note),
    })
    .pipe(
      Effect.map(answer =>
        Option.match(decodeJudgeAnswer(answer), {
          onNone: (): boolean | undefined => undefined,
          onSome: judgment => judgment.verdict === 'pass',
        }),
      ),
      Effect.catch(() => Effect.succeed<boolean | undefined>(undefined)),
    )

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

      /** Full-text retrieval order: BM25's ranked candidates, scored and cut to the caller's page. */
      const searchFullText = (scope: NoteScope | undefined, terms: ReadonlyArray<string>, now: number, limit: number) =>
        Effect.gen(function* () {
          const match = MemoryScoring.ftsMatchExpression(terms)
          if (match === undefined) return []
          const candidates = yield* store.searchFullText({ match, scope, limit: candidateLimit(limit) })
          return candidates
            .map(({ note, rank }) => ({ note, score: MemoryScoring.rankNote({ note, now, matchScore: MemoryScoring.reciprocalRank(rank) }) }))
            .sort(MemoryScoring.compareRanked)
            .slice(0, limit)
        })

      /** Fallback retrieval order for SQLite builds without FTS5: coverage × frequency, zero-scoring rows dropped. */
      const searchLike = (scope: NoteScope | undefined, terms: ReadonlyArray<string>, now: number, limit: number) =>
        Effect.gen(function* () {
          const found = yield* store.searchLike({ terms, scope, limit: candidateLimit(limit) })
          return found
            .map(note => ({ note, score: MemoryScoring.rankNote({ note, now, matchScore: MemoryScoring.likeMatchScore(note, terms) }) }))
            .filter(hit => hit.score > 0)
            .sort(MemoryScoring.compareRanked)
            .slice(0, limit)
        })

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
              const ranked = store.fullTextSearch ? yield* searchFullText(input.scope, terms, now, limit) : yield* searchLike(input.scope, terms, now, limit)
              if ((options.rerank ?? 'off') === 'off' || ranked.length < 2) return ranked
              const kernel = yield* Kernel
              if (Option.isNone(yield* Effect.option(kernel.operation(decideAsk)))) return ranked
              const verdicts = yield* Effect.forEach(
                ranked.slice(0, Math.min(ranked.length, rerankBudget)),
                hit => judgeRelevant(kernel, input.query, hit.note),
                { concurrency: 1 },
              )
              return MemoryScoring.applyRerank(ranked, verdicts)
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
          run: input => store.forgetNote(input.id),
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
