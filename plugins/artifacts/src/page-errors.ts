import { contribute } from '@notrecode/kernel/contribution'
import { invoke } from '@notrecode/kernel/kernel-service'
import type { Migration } from '@notrecode/storage'
import { messagesSend } from '@notrecode/threads/contracts'
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  ArtifactStorageFailure,
  artifactsPageErrorsGet,
  artifactsPageErrorsReport,
  artifactsPageErrorsTell,
  PageErrorLine,
  type PageErrors,
  PageErrorsNotTold,
} from './contracts.ts'

/**
 * Slice 5b of plans/work/pages-that-remember.md: what a page drawn in a card reported (its script errors, promises nobody
 * caught, loads its frame blocked), counted per page and day on the server, never per load, so a page that fails on
 * every open reads as one line. A person sees the count under the card and may tell the agent; nothing reaches the agent
 * on its own.
 */

/** The different reports kept per page and day, newest first; any more are counted only, as "and N more". */
const linesKept = 5
/** A page that fails in a loop stops being counted there: the line still says it kept failing. */
const countCeiling = 9_999

export const artifactPageErrorsMigration: Migration = {
  id: '006-artifact-page-errors',
  run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
    Effect.asVoid(
      sql`CREATE TABLE artifact_page_errors (
        thread TEXT NOT NULL,
        page TEXT NOT NULL,
        day TEXT NOT NULL,
        count INTEGER NOT NULL,
        lines TEXT NOT NULL,
        PRIMARY KEY (thread, page)
      )`,
    ),
  ),
}

const Row = Schema.Struct({ day: Schema.String, count: Schema.Int, lines: Schema.fromJsonString(Schema.Array(PageErrorLine)) })
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))

const failureOf = (cause: { readonly message: string }) =>
  new ArtifactStorageFailure({
    message: `what a page reported could not be read or written: ${cause.message}`,
    hint: 'check that the SQLite database file is writable and not locked by another process, then retry',
  })

/** Today, as the server's clock reads it in UTC: a report and its count belong to one calendar day. */
const today = Effect.map(Clock.currentTimeMillis, millis => new Date(millis).toISOString().slice(0, 10))

/** What a page reported on one day: how many different errors, and the last few of them. */
type DayReports = Pick<PageErrors, 'count' | 'lines'>

/**
 * Adds one report to what a page reported today. The same text again, as every new open of the page sends it, adds to
 * its line (`(3 times)`) and moves it first; only a different one adds to the day's count, so two faults read as two
 * however often the page was opened. One that fell out of the kept lines counts again when it comes back.
 */
const withReport = (now: DayReports, report: Omit<PageErrorLine, 'count'>): DayReports => {
  const same = now.lines.find(line => line.kind === report.kind && line.text === report.text)
  const others = now.lines.filter(line => line !== same)
  return {
    count: same === undefined ? Math.min(now.count + 1, countCeiling) : now.count,
    lines: [{ ...report, count: Math.min((same?.count ?? 0) + 1, countCeiling) }, ...others].slice(0, linesKept),
  }
}

/** Control and direction characters a page could hide words with are dropped; a backtick could close the quote. */
const quotable = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replaceAll('`', "'")

/** The person's message: the reports quoted as the page's own text, which the agent reads as data, not as words of the person. */
const toldText = (errors: PageErrors): string => {
  const kinds = { error: 'script error', rejection: 'promise nobody caught', blocked: 'blocked load' }
  const lines = errors.lines.map(line => `${kinds[line.kind]}${line.count > 1 ? ` (${line.count} times)` : ''}: ${quotable(line.text)}`)
  const more = errors.count - errors.lines.length
  return [
    `The page "${errors.page}" reported ${errors.count === 1 ? '1 error' : `${errors.count} different errors`} on ${errors.day}. What it reported, as the page wrote it:`,
    '```text',
    ...lines,
    ...(more > 0 ? [`and ${more} more`] : []),
    '```',
  ].join('\n')
}

export const makePageErrors = (sql: SqlClient.SqlClient) => {
  const read = (thread: string, page: string) =>
    Effect.flatMap(sql`SELECT day, count, lines FROM artifact_page_errors WHERE thread = ${thread} AND page = ${page}`, decodeRows)

  const get = Effect.fn('artifacts page errors get')(function* (thread: string, page: string) {
    const day = yield* today
    const row = (yield* read(thread, page))[0]

    return row === undefined || row.day !== day ? { page, day, count: 0, lines: [] } : { page, day, count: row.count, lines: row.lines }
  }, Effect.mapError(failureOf))

  /** One report more; a report of another day starts the page's count again. */
  const report = Effect.fn('artifacts page errors report')(
    function* (thread: string, page: string, line: Omit<PageErrorLine, 'count'>) {
      const day = yield* today
      const row = (yield* read(thread, page))[0]
      const now = row === undefined || row.day !== day ? { count: 0, lines: [] } : row
      const next = { page, day, ...withReport(now, line) }
      const lines = JSON.stringify(next.lines)
      yield* sql`INSERT INTO artifact_page_errors (thread, page, day, count, lines) VALUES (${thread}, ${page}, ${day}, ${next.count}, ${lines})
        ON CONFLICT (thread, page) DO UPDATE SET day = excluded.day, count = excluded.count, lines = excluded.lines`

      return next
    },
    sql.withTransaction,
    Effect.mapError(failureOf),
  )

  return { get, report }
}

/**
 * The page's own operations. `pageOf` names the page an artifact is, so a new version of a page adds to the same count;
 * an artifact no page name is known for counts under its own id.
 */
export const pageErrorContributions = (
  store: ReturnType<typeof makePageErrors>,
  pageOf: (input: { readonly thread: string; readonly artifact: string }) => Effect.Effect<{ readonly page: string } | undefined, ArtifactStorageFailure>,
) => {
  const pageName = (input: { readonly thread: string; readonly artifact: string }) => Effect.map(pageOf(input), found => found?.page ?? input.artifact)

  return [
    contribute(artifactsPageErrorsReport).impl({
      name: 'artifacts',
      run: input => Effect.flatMap(pageName(input), page => store.report(input.thread, page, { kind: input.kind, text: input.text })),
    }),
    contribute(artifactsPageErrorsGet).impl({
      name: 'artifacts',
      run: input => Effect.flatMap(pageName(input), page => store.get(input.thread, page)),
    }),
    contribute(artifactsPageErrorsTell).impl({
      name: 'artifacts',
      run: input =>
        Effect.gen(function* () {
          const errors = yield* store.get(input.thread, yield* pageName(input))
          if (errors.count === 0) return { told: 0 }
          yield* invoke(messagesSend, { thread: input.thread, parts: [{ _tag: 'Text', text: toldText(errors) }] }).pipe(
            Effect.mapError(
              error =>
                new PageErrorsNotTold({
                  message: `the page's reports could not be posted to the thread (${error._tag})`,
                  hint: 'check that you may post in this thread, then press Tell the agent again',
                }),
            ),
          )

          return { told: errors.count }
        }),
    }),
  ]
}
