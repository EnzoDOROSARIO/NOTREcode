import { Effect } from 'effect'
import { scanOf } from '@notrecode/storage/statement-counts'
import type { Engine } from './engines.ts'
import type { SourceStatement } from './source.ts'

const schema = /^(?:CREATE|ALTER|DROP)\b/iu
/** Rows handed over as values read nothing. */
const writesOnly = /^(?:INSERT|REPLACE)\b(?![\s\S]*\bSELECT\b)/iu
/** The whole filter is a `?`: the running code writes it, and SQLite would plan a filter that is not there. */
const openFilter = /\bWHERE\s+\?(?=\s*(?:$|\)|ORDER\b|GROUP\b|LIMIT\b|RETURNING\b|AND\b))/iu

/** What a statement reads whole, by table; `unplanned` says why SQLite would not plan its text. */
export interface PlannedStatement extends SourceStatement {
  readonly scans: ReadonlyArray<string>
  readonly unplanned: string | undefined
}

/** The tables a plan's name can stand for: itself, or every table the statement gives that alias (a CTE is none). */
const tablesOf = (name: string, sql: string, tables: ReadonlySet<string>) =>
  tables.has(name)
    ? [name]
    : [...sql.matchAll(/["`]?(\w+)["`]?\s+(?:AS\s+)?["`]?(\w+)["`]?/giu)].flatMap(([, table = '', alias]) =>
        alias === name && tables.has(table) ? [table] : [],
      )

/**
 * Makes the tables and indexes the source files declare, on an empty database. A file may change a table
 * another one makes, so what fails is tried again until nothing more succeeds; the rest is answered, not hidden.
 */
export const makeTables = Effect.fn('sql plans make tables')(function* (engine: Engine, statements: ReadonlyArray<SourceStatement>) {
  let left = statements.filter(each => schema.test(each.sql)).map(each => ({ ...each, unplanned: '' }))
  let before = Number.POSITIVE_INFINITY
  while (left.length > 0 && left.length < before) {
    before = left.length
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- a table exists before the index on it
    const tried = yield* Effect.forEach(left, each =>
      engine.run(each.sql).pipe(
        Effect.as([]),
        Effect.catch(error => Effect.succeed([{ ...each, unplanned: error.message }])),
      ),
    )
    left = tried.flat()
  }

  return left
})

/** An index SQLite builds for one query and throws away reads the whole table first: `SEARCH s USING AUTOMATIC …`. */
const builtFor = (step: string) => /^SEARCH (\S+) USING AUTOMATIC /.exec(step)?.[1]

/** Asks SQLite how it would search for each statement; the values stay unbound, the plan does not depend on them. */
export const planStatements = Effect.fn('sql plans plan')(function* (engine: Engine, statements: ReadonlyArray<SourceStatement>) {
  const tables = new Set((yield* engine.run("SELECT name FROM sqlite_master WHERE type = 'table'")).map(row => String(row.name)))
  const plan = (each: SourceStatement) =>
    engine.run(`EXPLAIN QUERY PLAN ${each.sql}`).pipe(
      Effect.map((steps): PlannedStatement => {
        const names = steps.map(step => String(step.detail)).flatMap(step => scanOf(step)?.split(' ')[0] ?? builtFor(step) ?? [])

        return { ...each, scans: [...new Set(names.flatMap(name => tablesOf(name, each.sql, tables)))], unplanned: undefined }
      }),
      Effect.catch(error => Effect.succeed<PlannedStatement>({ ...each, scans: [], unplanned: error.message })),
    )
  const planned = yield* Effect.forEach(
    statements.filter(each => !each.once && !schema.test(each.sql) && !writesOnly.test(each.sql)),
    each =>
      openFilter.test(each.sql) ? Effect.succeed<PlannedStatement>({ ...each, scans: [], unplanned: 'its filter is written while the code runs' }) : plan(each),
  )

  return { tables, planned }
})
