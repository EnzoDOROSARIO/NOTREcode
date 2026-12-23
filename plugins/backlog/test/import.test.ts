import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { backlogGet, backlogImport, backlogList } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 20_000) // boots the local runtime

/** A DSH backlog database as DSH writes it: `items` rows holding the item JSON, and the alias table. */
const dshBacklogFixture = (filename: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE TABLE items (item_id TEXT PRIMARY KEY, status TEXT NOT NULL, project TEXT, last_activity_at INTEGER NOT NULL, origin TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, item TEXT NOT NULL)`
    yield* sql`CREATE TABLE aliases (alias TEXT PRIMARY KEY, item_id TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL)`
    const todo = {
      id: 7,
      title: 'Review the HextaUI blocks',
      body: 'Compare b:abcd with the current kit.\n\n- one\n- two',
      kind: 'idea',
      status: 'todo',
      project: '/src/app',
      tags: ['idea', 'good first issue'],
      links: [
        { type: 'url', target: 'https://hexta.dev/blocks' },
        { type: 'thread', target: 'session-old', relation: 'attempt' },
      ],
      attachments: [{ name: 'shot.png' }],
      actors: [{ id: 'user', role: 'owner' }],
      pinned: true,
      humanFields: ['status'],
      createdAt: 2_000,
      lastActivityAt: 5_000,
      priority: 'high',
      events: [{ at: 2_000, actor: 'user', kind: 'created', detail: 'seed' }],
    }
    const done = {
      id: 8,
      title: 'Drop the old tab strip',
      body: '',
      kind: 'task',
      status: 'done',
      project: null,
      tags: [],
      links: [],
      createdAt: 3_000,
      lastActivityAt: 4_000,
    }
    const deleted = {
      id: 9,
      title: 'Removed',
      body: '',
      kind: 'task',
      status: 'dropped',
      project: null,
      tags: [],
      links: [],
      createdAt: 3_000,
      lastActivityAt: 4_000,
    }
    yield* sql`INSERT INTO items (item_id, status, project, last_activity_at, origin, deleted, item) VALUES
      ('01M5TODO', 'todo', '/src/app', 5000, 'user', 0, ${JSON.stringify(todo)}),
      ('01M5DONE', 'done', NULL, 4000, 'user', 0, ${JSON.stringify(done)}),
      ('01M5DELE', 'dropped', NULL, 4000, 'user', 1, ${JSON.stringify(deleted)})`
    yield* sql`INSERT INTO aliases (alias, item_id, kind, created_at) VALUES
      ('ky24', '01M5TODO', 'short', 2000),
      ('7', '01M5TODO', 'legacy', 2000),
      ('8', '01M5DONE', 'legacy', 3000)`
  }).pipe(Effect.provide(SqlitePlatform.open({ filename, readonly: false })), Effect.orDie)

describe('backlog.import', () => {
  live('imports DSH items with their fields, dates and provenance, once, and narrows by ids on a dry run', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const filename = `${dirs.root}/dsh-backlog.db`
      yield* dshBacklogFixture(filename)
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invoke = <A, E>(effect: Effect.Effect<A, E, never>) => effect.pipe(withInvocation(human('local')))

          const dry = yield* invoke(kernel.invoke(backlogImport, { source: 'dsh', path: filename, dryRun: true }))
          assert.deepInclude(dry, { dryRun: true, offered: 2, imported: 2, skipped: 0, missing: [] })
          assert.deepStrictEqual(
            dry.items.map(item => [item.ref, item.state, item.item]),
            [
              ['8', 'would-create', null],
              ['ky24', 'would-create', null],
            ],
          )
          assert.strictEqual((yield* invoke(kernel.invoke(backlogList, {}))).items.length, 0, 'a dry run writes nothing')

          const first = yield* invoke(kernel.invoke(backlogImport, { source: 'dsh', path: filename }))
          assert.deepInclude(first, { offered: 2, imported: 2, skipped: 0 })
          const created = first.items.find(item => item.ref === 'ky24')
          assert.strictEqual(created?.state, 'created')
          assert.strictEqual(typeof created?.item, 'string')
          const item = (yield* invoke(kernel.invoke(backlogGet, { id: created?.item ?? '' }))).item
          assert.deepInclude(item, {
            title: 'Review the HextaUI blocks',
            status: 'todo',
            priority: 'high',
            createdAt: 2_000,
            updatedAt: 5_000,
            createdBy: { id: 'dshfiles', kind: 'service' },
          })
          assert.deepStrictEqual(item.tags, ['dshfiles', 'dsh-ky24', 'idea', 'good-first-issue'])
          assert.deepStrictEqual(
            item.links.map(link => [link.type, link.target, link.relation]),
            [['url', 'https://hexta.dev/blocks', 'related']],
          )
          assert.include(item.body, 'dsh#abcd', 'DSH b: refs never become links here')
          assert.notInclude(item.body, 'b:abcd')
          assert.include(item.body, 'Imported from dshfiles backlog #ky24 (01M5TODO) — status todo')
          const done = first.items.find(entry => entry.ref === '8')
          assert.deepInclude((yield* invoke(kernel.invoke(backlogGet, { id: done?.item ?? '' }))).item, { status: 'done', priority: 'none' })

          const again = yield* invoke(kernel.invoke(backlogImport, { source: 'dsh', path: filename }))
          assert.deepInclude(again, { imported: 0, skipped: 2 })
          assert.deepStrictEqual(
            again.items.map(entry => [entry.ref, entry.state, entry.item]),
            first.items.map(entry => [entry.ref, 'existing', entry.item]),
          )
          assert.strictEqual((yield* invoke(kernel.invoke(backlogList, {}))).items.length, 2, 'a rerun adds nothing')

          const narrowed = yield* invoke(kernel.invoke(backlogImport, { source: 'dsh', path: filename, ids: ['01M5DONE', 'nope'], dryRun: true }))
          assert.deepInclude(narrowed, { offered: 1, imported: 0, skipped: 1, missing: ['nope'] })
        }),
      )
    }),
  )

  live('refuses a database that is not DSH backlog, naming the missing tables and the fix', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const filename = `${dirs.root}/other.db`
      yield* Effect.orDie(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`CREATE TABLE notes (id INTEGER PRIMARY KEY)`
        }).pipe(Effect.provide(SqlitePlatform.open({ filename, readonly: false }))),
      )
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const error = yield* Effect.flip(kernel.invoke(backlogImport, { source: 'dsh', path: filename }).pipe(withInvocation(human('local'))))
          assert.strictEqual(error._tag, 'BacklogImportFailure')
          assert.include(error.message, 'missing tables')
          assert.include(error.hint, 'DSH_HOME')
        }),
      )
    }),
  )
})
