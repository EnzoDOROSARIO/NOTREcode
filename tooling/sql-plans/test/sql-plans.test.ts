import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Record } from 'effect'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { engines } from '../engines.ts'
import { smallTables } from '../small.ts'
import { sourceStatements } from '../source.ts'
import { today } from '../today.ts'
import { unread } from '../unread.ts'
import { type Lists, redsOf } from '../verdict.ts'

/**
 * What this check does not see:
 * - the tables of connected services (packages/outside-sync): each service brings its own names;
 * - filters between all and none: of a statement with optional parts, the text with all of them and the text with none are planned;
 * - statements built while the code runs, but for the texts tooling/sql-plans/unread.ts gives;
 * - how many rows a search through an index reads.
 */

/** Both SQLite versions: the one this Node has, and the one of the Node the live server runs on. */
const redsIn = (files: Readonly<Record<string, string>>, lists: Lists) =>
  Effect.gen(function* () {
    const both = [yield* engines.ofNode, yield* engines.ofLiveServer]

    return yield* redsOf(
      both,
      sourceStatements(Object.keys(files), file => files[file]),
      lists,
    )
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.scoped)

const sources = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../../..')
  const tops = yield* Effect.forEach(['packages', 'plugins', 'apps'], top =>
    Effect.map(fs.readDirectory(path.join(root, top)), names => names.map(name => `${top}/${name}/src`)),
  )
  const files = yield* Effect.forEach(
    tops.flat(),
    folder =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(path.join(root, folder)))) return []
        const names = yield* fs.readDirectory(path.join(root, folder), { recursive: true })

        return names.filter(name => /\.tsx?$/u.test(name) && !/(?:^|\/)test\/|\.test\./u.test(name)).map(name => `${folder}/${name}`)
      }),
    { concurrency: 32 },
  )
  const read = yield* Effect.forEach(files.flat().toSorted(), file => Effect.map(fs.readFileString(path.join(root, file)), text => [file, text] as const), {
    concurrency: 64,
  })
  const plan = yield* fs.readFileString(path.join(root, 'plans/work/database-speed.md'))

  return { files: Object.fromEntries(read), openRows: new Set([...plan.matchAll(/^- \[ \] .*\^([a-z0-9]{8})\b/gmu)].map(([, id = '']) => id)) }
})

describe('the statements of the sources', () => {
  // reason: it reads and parses every source file (about 3 800) and plans 1 400 statements twice: 3 s alone, more on a loaded host.
  it.live(
    'read no growing table whole, but for a written reason or an open plan row',
    () =>
      Effect.gen(function* () {
        const { files, openRows } = yield* sources
        const small = new Set(smallTables.flatMap(group => group.tables))

        assert.deepStrictEqual(yield* redsIn(files, { small, unread, today, openRows }), [])
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})

const tables = `
  sql\`CREATE TABLE runs (run_id TEXT PRIMARY KEY, kind TEXT, state TEXT, owner TEXT, lease_until INTEGER)\`
  sql\`CREATE INDEX runs_state ON runs (state)\`
  sql\`CREATE INDEX runs_driven ON runs (lease_until) WHERE owner IS NOT NULL\`
  sql\`CREATE TABLE run_line (run_id TEXT PRIMARY KEY, goes_first INTEGER, created_at INTEGER, until INTEGER)\`
`
const none: Lists = { small: new Set(), unread: [], today: [], openRows: new Set() }
const reads = (statement: string, lists: Partial<Lists> = {}) => redsIn({ 'a.ts': `${tables}\n${statement}` }, { ...none, ...lists })
const wholeRuns = 'sql`SELECT kind FROM runs WHERE kind = ${kind}`'
const entry = { file: 'a.ts', begins: 'SELECT kind FROM runs', row: 'dbkey6r3' }

describe('the check', () => {
  // The statement as it was until 2026-12-24: 995 of 1 511 s of SQL in 33 minutes of the live server.
  it.live('refuses the turns waiting in line as they were read, on the tables of the runs plugin', () =>
    Effect.gen(function* () {
      const { files } = yield* sources
      const runs = Record.filter(files, (_, file) => file.startsWith('plugins/runs/src/'))
      const before = `const waiting = at => sql\`SELECT l.run_id AS run_id, l.goes_first AS goes_first FROM run_line l JOIN runs r ON r.run_id = l.run_id
        WHERE l.until > \${at} AND r.state NOT IN ('completed', 'cancelled') AND (r.owner IS NULL OR r.lease_until IS NULL OR r.lease_until <= \${at})
        ORDER BY l.goes_first DESC, l.created_at, l.run_id\``
      const reds = yield* redsIn({ ...runs, 'before.ts': before }, { ...none, small: new Set(['run_line']) })
      const [red, ...more] = reds.filter(each => each.startsWith('before.ts'))
      assert.isEmpty(more)
      assert.include(red, 'reads all of runs (SQLite ')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('names the one SQLite version that reads the table whole', () =>
    Effect.gen(function* () {
      const [node, live] = yield* Effect.all([engines.ofNode, engines.ofLiveServer]).pipe(
        Effect.provide(SqlitePlatform.node({ filename: ':memory:' })),
        Effect.scoped,
      )
      const reds = yield* reads(`sql\`SELECT COUNT(*) FROM (
        SELECT run_id FROM runs WHERE owner IS NOT NULL AND lease_until > \${at}
        UNION SELECT run_id FROM runs WHERE state = 'running')\``)
      assert.notStrictEqual(node.version, live.version)
      assert.lengthOf(reds, 1)
      assert.include(reds[0], `reads all of runs (SQLite ${node.version})`)
    }),
  )

  it.live('lets a lookup, a small table and a written reason pass, the reason for one statement only', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* reads('sql`SELECT kind FROM runs WHERE run_id = ${id}`'), [])
      assert.deepStrictEqual(yield* reads(wholeRuns, { small: new Set(['runs']) }), [])
      const marked = `// whole-table-read: a person asks for it once.\n${wholeRuns}`
      assert.deepStrictEqual(yield* reads(marked), [])
      assert.lengthOf(yield* reads(`${marked}\n${wholeRuns}`), 1)
    }),
  )

  it.live('keeps the list of today true: each entry reads a table whole and has an open plan row', () =>
    Effect.gen(function* () {
      const openRows = new Set([entry.row])
      assert.deepStrictEqual(yield* reads(wholeRuns, { today: [entry], openRows }), [])
      const closed = yield* reads(wholeRuns, { today: [entry] })
      assert.include(closed.join('\n'), '^dbkey6r3 is no open row')
      const repaired = yield* reads('sql`SELECT kind FROM runs WHERE run_id = ${id}`', { today: [entry], openRows })
      assert.include(repaired.join('\n'), 'Delete the entry')
    }),
  )

  it.live('refuses a reason, an unread entry and a small table that no longer hold', () =>
    Effect.gen(function* () {
      const reds = yield* reads('// whole-table-read: old.\nsql`SELECT kind FROM runs WHERE run_id = ${id}`', {
        small: new Set(['gone']),
        unread: [{ file: 'a.ts', begins: 'SELECT kind', why: 'old' }],
      })
      assert.lengthOf(reds, 3)
    }),
  )

  it.live('plans a statement with its optional filters and without them', () =>
    Effect.gen(function* () {
      const optional = (when: string) => `sql\`SELECT kind FROM runs WHERE \${sql.and([...(filter.id === undefined ? [] : [${when}])])}\``
      const [red, ...more] = yield* reads(optional('sql`run_id = ${filter.id}`'))
      assert.isEmpty(more)
      assert.include(red, '"SELECT kind FROM runs WHERE (1 = 1)" reads all of runs')
      const always = 'sql`SELECT kind FROM runs WHERE ${sql.and([sql`run_id = ${id}`, ...(kind === undefined ? [] : [sql`kind = ${kind}`])])}`'
      assert.deepStrictEqual(yield* reads(always), [])
    }),
  )

  it.live('judges the texts given for a statement instead of its form without filters, each one', () =>
    Effect.gen(function* () {
      const statement = 'sql`SELECT kind FROM runs WHERE ${sql.and([...(id === undefined ? [] : [sql`run_id = ${id}`])])}`'
      const given = (...sent: ReadonlyArray<string>) =>
        reads(statement, { unread: [{ file: 'a.ts', begins: 'SELECT kind', why: 'a caller always names a run', sent }] })
      assert.deepStrictEqual(yield* given('SELECT kind FROM runs WHERE run_id = ?'), [])
      const reds = yield* given('SELECT kind FROM runs WHERE run_id = ?', 'SELECT kind FROM runs WHERE kind = ?')
      assert.lengthOf(reds, 1)
      assert.include(reds[0], 'WHERE kind = ?')
    }),
  )

  it.live('asks for the text of a statement it cannot plan, and judges that text', () =>
    Effect.gen(function* () {
      const built = 'sql`SELECT kind FROM ${table} WHERE state = 1`'
      assert.include((yield* reads(built)).join('\n'), 'SQLite cannot plan')
      const why = 'the table is known only while the code runs'
      assert.lengthOf(yield* reads(built, { unread: [{ file: 'a.ts', why, sent: ['SELECT kind FROM runs WHERE kind = ?'] }] }), 1)
      assert.deepStrictEqual(yield* reads(built, { unread: [{ file: 'a.ts', why, sent: ['SELECT kind FROM runs WHERE state = ?'] }] }), [])
    }),
  )
})
