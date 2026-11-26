/**
 * Fault injection for the runs journal, in test code only: a `Statement.CurrentTransformer` counts every write a
 * simulated process makes and interrupts the process (a crash) at a chosen one, or fails it with a SQLite `SqlError`
 * (busy). No production path knows about it: the kernel is the real one and the database is real SQLite.
 */
import { Deferred, Effect } from 'effect'
import { Statement } from 'effect/sql'

/** A crash before the n-th counted write, or before the n-th (default first) write matching `match`. */
export type CrashPoint = { readonly write: number } | { readonly match: RegExp; readonly nth?: number }

/** One per simulated process lifetime: the transformer, and what it saw, threw at, and injected. */
export interface SqlFaults {
  /** False while the kernel boots: migrations insert into `_migrations`, which must not count nor crash. */
  armed: boolean
  /** Set by the crash: every later statement, reads and finalizers included, is interrupted. */
  dead: boolean
  /** Compiled SQL of each counted write, whitespace collapsed, at most 80 chars. */
  readonly writes: Array<string>
  readonly crashed: Deferred.Deferred<string>
  readonly crash: CrashPoint | undefined
  /** Fails the next `times` writes matching `match` with a `SqlError` ("no such function"), the way SQLite reports busy. */
  readonly busy: { readonly match: RegExp; times: number } | undefined
}

export const makeSqlFaults = (options: {
  readonly crash?: CrashPoint | undefined
  readonly busy?: { readonly match: RegExp; readonly times: number } | undefined
}) =>
  Effect.map(Deferred.make<string>(), (crashed): SqlFaults => ({ armed: false, dead: false, writes: [], crashed, crash: options.crash, busy: options.busy }))

const isWrite = (sql: string) => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql)

const summarize = (sql: string) => sql.replace(/\s+/g, ' ').slice(0, 80)

/** `sql` is the transformer's own constructor, so a statement it returns is executed, not transformed again. */
const transformer = (faults: SqlFaults): Statement.Transformer => {
  let matched = 0
  return (statement: Statement.Statement<unknown>, sql: Statement.Constructor) =>
    Effect.suspend(() => {
      // A crash interrupts everything after it, reads and finalizers too: a dead process can no longer touch the file.
      if (faults.dead) return Effect.interrupt
      const [text] = statement.compile()
      if (!faults.armed || !isWrite(text)) return Effect.succeed(statement)
      faults.writes.push(summarize(text))
      const crash = faults.crash
      if (crash !== undefined) {
        const hit = 'write' in crash ? faults.writes.length === crash.write : crash.match.test(text) && ++matched === (crash.nth ?? 1)
        if (hit) {
          faults.dead = true
          return Effect.andThen(Deferred.succeed(faults.crashed, summarize(text)), Effect.interrupt)
        }
      }
      const busy = faults.busy
      if (busy !== undefined && busy.times > 0 && busy.match.test(text)) {
        busy.times -= 1
        // SQLite's own "no such function" error: the runs journal maps any SqlError to JournalError without reading it.
        return Effect.succeed(sql.unsafe<Record<string, never>>('SELECT faults_injected_sqlite_busy()'))
      }
      return Effect.succeed(statement)
    })
}

/** Runs `effect` with `faults` as the statement transformer; use this around every simulated process lifetime. */
export const withSqlFaults =
  (faults: SqlFaults) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, Statement.CurrentTransformer, transformer(faults))

/** Reads and second-process work: no counting, no crashing. */
export const withoutSqlFaults = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.provideService(effect, Statement.CurrentTransformer, undefined)
