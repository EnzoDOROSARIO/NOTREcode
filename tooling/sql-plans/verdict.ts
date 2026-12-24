import { Effect } from 'effect'
import type { Engine } from './engines.ts'
import { makeTables, planStatements } from './plans.ts'
import type { SourceStatement } from './source.ts'
import type { Unread } from './unread.ts'

/** A statement that reads a whole growing table today, by how its text starts, and the open plan row that repairs it. */
export interface Today {
  readonly file: string
  readonly begins: string
  readonly row: string
}

export interface Lists {
  readonly small: ReadonlySet<string>
  readonly unread: ReadonlyArray<Unread>
  readonly today: ReadonlyArray<Today>
  /** The ids of the plan rows still to do. */
  readonly openRows: ReadonlySet<string>
}

interface Judged extends SourceStatement {
  /** The growing tables it reads whole, with the SQLite versions that do. */
  readonly scans: ReadonlyMap<string, ReadonlyArray<string>>
  /** What SQLite says when it cannot plan the text. */
  readonly unplanned: string | undefined
}

const placeOf = (each: SourceStatement) => (each.line === 0 ? each.file : `${each.file}:${each.line}`)
/** The forms of one statement share this: its optional parts all there, and all left out. */
const statementOf = (each: SourceStatement) => `${placeOf(each)} ${each.whole}`
const startOf = (sql: string) => (sql.length > 90 ? `${sql.slice(0, 90)}…` : sql)
/** The start of a statement another one completes: that one is planned whole. */
const isPart = (each: Judged) => each.unplanned === 'incomplete input' && /^WITH\b/iu.test(each.sql)
/** One text can start another, longer one: then the entry that is the whole text means that one. */
const meant = (entry: Today, statements: ReadonlyArray<Judged>) => {
  const starting = statements.filter(each => each.file === entry.file && each.whole.startsWith(entry.begins))
  const same = starting.filter(each => each.whole === entry.begins)

  return same.length > 0 ? same : starting
}

const judge = Effect.fn('sql plans judge')(function* (engines: ReadonlyArray<Engine>, statements: ReadonlyArray<SourceStatement>, lists: Lists) {
  const sent = lists.unread.flatMap(({ file, sent = [] }) =>
    sent.map((sql): SourceStatement => ({ file, line: 0, sql, whole: sql, mark: undefined, once: false })),
  )
  const all = [...statements, ...sent]
  // One after the other: each works on its own database, but on one thread.
  const plans = yield* Effect.forEach(engines, engine =>
    makeTables(engine, statements).pipe(
      Effect.andThen(planStatements(engine, all)),
      Effect.map(plan => ({ ...plan, version: engine.version })),
    ),
  )
  const judged = (plans[0]?.planned ?? []).map((each, index): Judged => {
    const scans = new Map<string, Array<string>>()
    for (const { version, planned } of plans)
      for (const table of planned[index]?.scans ?? []) if (!lists.small.has(table)) scans.set(table, [...(scans.get(table) ?? []), version])

    return { ...each, scans, unplanned: plans.map(({ planned }) => planned[index]?.unplanned).find(why => why !== undefined) }
  })

  return { judged, tables: new Set(plans.flatMap(plan => [...plan.tables])) }
})

/** What is wrong with the statements of the sources, one line each with the next step; empty when nothing is. */
export const redsOf = Effect.fn('sql plans reds')(function* (engines: ReadonlyArray<Engine>, statements: ReadonlyArray<SourceStatement>, lists: Lists) {
  const { judged, tables } = yield* judge(engines, statements, lists)
  const listed = lists.today.map(entry => ({ entry, statements: meant(entry, judged) }))
  const known = new Set(listed.flatMap(each => each.statements))
  const unread = lists.unread.map(entry => ({
    entry,
    // With texts of its own it stands for every form of the statement, without them only for a form SQLite cannot plan.
    statements: judged.filter(
      each =>
        each.line !== 0 &&
        each.file === entry.file &&
        each.whole.startsWith(entry.begins ?? '') &&
        (each.unplanned !== undefined || (entry.sent !== undefined && each.scans.size > 0)),
    ),
  }))
  const excused = new Set(unread.flatMap(each => each.statements))
  // The texts it sends are planned instead: a form with every filter left out may be one nobody sends.
  const replaced = new Set(unread.flatMap(each => (each.entry.sent === undefined ? [] : each.statements.map(statementOf))))
  const scanning = new Set(judged.filter(each => each.scans.size > 0).map(statementOf))

  const reads = judged.flatMap(each => {
    if (each.line !== 0 && replaced.has(statementOf(each)))
      return each.mark === undefined ? [] : [`${placeOf(each)}: its texts in tooling/sql-plans/unread.ts are checked. Delete its whole-table-read comment.`]
    if (each.unplanned !== undefined)
      return excused.has(each) || isPart(each)
        ? []
        : [`${placeOf(each)}: SQLite cannot plan "${startOf(each.sql)}" (${each.unplanned}). Write the text it sends into tooling/sql-plans/unread.ts.`]
    if (each.scans.size === 0)
      return each.mark === undefined || scanning.has(statementOf(each))
        ? []
        : [`${placeOf(each)}: this statement reads no growing table whole any more. Delete its whole-table-read comment.`]
    if (each.mark !== undefined || known.has(each)) return []
    const whole = [...each.scans].map(([table, versions]) => `${table} (SQLite ${versions.join(' and ')})`).join(', ')

    return [
      `${placeOf(each)}: "${startOf(each.sql)}" reads all of ${whole}. Give its search an index; ` +
        'if reading everything is right, say why in a comment in front of it: // whole-table-read: <why>',
    ]
  })
  const entries = listed.flatMap(({ entry, statements: found }) => {
    const place = `tooling/sql-plans/today.ts, ${entry.file} "${startOf(entry.begins)}"`
    if (new Set(found.map(each => each.whole)).size > 1) return [`${place}: more than one statement starts like this. Write more of its text.`]
    if (!found.some(each => each.scans.size > 0)) return [`${place}: no such statement reads a growing table whole any more. Delete the entry.`]
    if (found.some(each => each.mark !== undefined)) return [`${place}: the statement also has a whole-table-read comment. Keep one of the two.`]
    if (!lists.openRows.has(entry.row))
      return [`${place}: ^${entry.row} is no open row of plans/work/database-speed.md. Repair the statement, or name the row that will.`]

    return []
  })

  return [
    ...reads,
    ...entries,
    ...unread.flatMap(({ entry, statements: found }) =>
      found.length > 0
        ? []
        : [`tooling/sql-plans/unread.ts, ${entry.file} "${entry.begins ?? ''}": every such statement can be judged from the source now. Delete the entry.`],
    ),
    ...[...lists.small]
      .filter(table => !tables.has(table))
      .map(table => `tooling/sql-plans/small.ts: no source makes the table ${table}. Delete it from the list.`),
  ]
})
