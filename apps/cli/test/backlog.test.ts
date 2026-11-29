import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { recordOutput, runCliIn, scratch, withScript } from './harness.ts'

const Board = Schema.fromJsonString(Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })) }))

/** `backlog.claim` and `backlog.release` answer the item; the lease is what the flags asked for, so it is read back. */
const Item = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    status: Schema.String,
    revision: Schema.Int,
    claim: Schema.NullOr(Schema.Struct({ holder: Schema.Struct({ id: Schema.String, kind: Schema.String }), at: Schema.Int, until: Schema.Int })),
  }),
)

/** `backlog.start`: the attempt it opened, without the whole item. */
const StartResult = Schema.fromJsonString(
  Schema.Struct({
    item: Schema.Struct({ id: Schema.String, status: Schema.String }),
    threadId: Schema.String,
    runId: Schema.String,
    workspace: Schema.NullOr(Schema.String),
    reviewMode: Schema.String,
  }),
)

/** `backlog.reconcile`: what it would not settle by itself. */
const ReconcileReport = Schema.fromJsonString(
  Schema.Struct({
    runs: Schema.Array(Schema.Struct({ id: Schema.String, reason: Schema.String })),
    expired: Schema.Array(Schema.String),
    sources: Schema.Array(Schema.Unknown),
  }),
)

describe('mao backlog: generated commands with the exposure render specs', () => {
  it.live(
    'bare `mao backlog` lists the board by column; get, move (column ids complete), comment and sync read as text',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { builtin: { backlog: { enabled: true } } } }))
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const record = (name: string, args: ReadonlyArray<string>, output: string, ids: ReadonlyArray<string>) =>
          recordOutput({
            name,
            command: `mao ${args.map(arg => (/\s/u.test(arg) ? `'${arg}'` : ids.includes(arg) ? `<item${ids.indexOf(arg) + 1}>` : arg)).join(' ')}`,
            text: output,
            replace: [[dirs.home, '<home>'], [dirs.project, '<project>'], ...ids.map((id, index) => [id, `<item${index + 1}>`] as const)],
          })

        assert.isTrue((yield* mao('backlog', 'create', '--title', 'Fix the login', '--priority', 'high')).success)
        assert.isTrue((yield* mao('backlog', 'create', '--title', 'Write docs')).success)
        const items = Schema.decodeUnknownSync(Board)((yield* mao('backlog', 'list', '--json')).stdout).items
        const login = items.find(item => item.title === 'Fix the login')?.id ?? ''
        const ids = items.map(item => item.id)

        const board = yield* mao('backlog')
        assert.isTrue(board.success, board.output)
        assert.match(board.stdout, new RegExp(`^Inbox \\(inbox\\)\\n  b:${login}\\thigh\\t-\\t-\\tFix the login$`, 'mu'))
        assert.match(board.stdout, /^Done \(done\)\n {2}-$/mu)
        yield* record('backlog-list', ['backlog'], board.output, ids)

        assert.isTrue((yield* mao('backlog', 'comment', login, '--body', 'Repro on Safari')).success)
        const moved = yield* mao('backlog', 'move', login, '--status', 'done')
        assert.match(moved.stdout, new RegExp(`^b:${login} → done \\(revision \\d+\\)$`, 'mu'))
        yield* record('backlog-move', ['backlog', 'move', login, '--status', 'done'], moved.output, ids)

        const got = yield* mao('backlog', 'get', login)
        assert.include(got.stdout, `b:${login}  Fix the login`)
        assert.include(got.stdout, 'done · high · unclaimed')
        assert.match(got.stdout, /spent \$0\.00 · 0 calls · 0 tokens · last: moved /u)
        assert.include(got.stdout, 'Repro on Safari')
        yield* record('backlog-get', ['backlog', 'get', login], got.output, ids)

        const sync = yield* mao('backlog', 'sync')
        assert.include(sync.stdout, 'no tracker configured')
        yield* record('backlog-sync', ['backlog', 'sync'], sync.output, ids)

        // Column ids complete `--status` (backlog.list `columns`); item ids complete the positional id (`items`).
        const columns = yield* mao('__complete', '--', 'backlog', 'move', '--status', '')
        assert.deepStrictEqual(columns.stdout.trim().split('\n'), ['inbox', 'todo', 'doing', 'review', 'done', 'dropped'])
        const itemIds = yield* mao('__complete', '--', 'backlog', 'get', '')
        assert.sameMembers(itemIds.stdout.trim().split('\n'), ids)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // About a dozen in-process boots of the full CLI profile with the backlog's SQLite tables.
    30_000,
  )

  it.live(
    'claim takes an item with its generated holder and lease flags; start names the run and thread it opened; reconcile prints its report',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { builtin: { backlog: { enabled: true } } } }))
        // One scripted turn, so a start spends nothing and its run parks at the review gate the same way every time.
        const env = yield* withScript(dirs, JSON.stringify([{ text: ['Done.'], usage: { inputTokens: 3, outputTokens: 1 } }]))
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args, env })
        const record = (name: string, args: ReadonlyArray<string>, output: string, ids: ReadonlyArray<string>) =>
          recordOutput({
            name,
            command: `mao ${args.map(arg => (/\s/u.test(arg) ? `'${arg}'` : ids.includes(arg) ? `<item${ids.indexOf(arg) + 1}>` : arg)).join(' ')}`,
            text: output,
            replace: [[dirs.home, '<home>'], [dirs.project, '<project>'], ...ids.map((id, index) => [id, `<item${index + 1}>`] as const)],
          })

        const titles = ['Fix the login', 'Write docs', 'Ship the release']
        for (const title of titles) assert.isTrue((yield* mao('backlog', 'create', '--title', title)).success)
        const items = Schema.decodeUnknownSync(Board)((yield* mao('backlog', 'list', '--json')).stdout).items
        const idOf = (title: string) => items.find(item => item.title === title)?.id ?? ''
        const ids = items.map(item => item.id)
        const login = idOf('Fix the login')
        const docs = idOf('Write docs')
        const release = idOf('Ship the release')

        // The flags are generated from `backlog.claim`'s input schema: a `holder` Principal nests as `--holder.id` and
        // `--holder.kind`, and the lease is the bounded integer `--lease-minutes`. The board line names the holder it took.
        const claimed = yield* mao('backlog', 'claim', login, '--holder.id', 'someone', '--holder.kind', 'agent', '--lease-minutes', '30')
        assert.isTrue(claimed.success, claimed.output)
        assert.match(claimed.stdout, new RegExp(`^b:${login}\\tinbox\\t-\\tsomeone\\tFix the login$`, 'mu'))
        yield* record(
          'backlog-claim',
          ['backlog', 'claim', login, '--holder.id', 'someone', '--holder.kind', 'agent', '--lease-minutes', '30'],
          claimed.output,
          ids,
        )

        // The same holder renews; `--json` prints the item, whose claim carries the lease those flags asked for.
        const renewed = yield* mao('backlog', 'claim', login, '--holder.id', 'someone', '--holder.kind', 'agent', '--lease-minutes', '30', '--json')
        assert.isTrue(renewed.success, renewed.output)
        const holding = Schema.decodeUnknownSync(Item)(renewed.stdout)
        assert.strictEqual(holding.id, login)
        assert.deepStrictEqual(holding.claim?.holder, { id: 'someone', kind: 'agent' })
        assert.strictEqual((holding.claim?.until ?? 0) - (holding.claim?.at ?? 0), 30 * 60_000)

        // `start` claims the item for the agent, opens a thread and a run, and names both plus the review gate.
        const started = yield* mao('backlog', 'start', docs, '--wait')
        assert.isTrue(started.success, started.output)
        assert.match(started.stdout, new RegExp(`^b:${docs} review: run [0-9a-f-]{36} on thread [0-9a-f-]{36}$`, 'mu'))
        assert.match(
          started.output,
          /^next: `mao runs show [0-9a-f-]{36}` \(a parked run: `mao runs approve [0-9a-f-]{36}`\), then `mao review list` \(review gate: human\)$/mu,
        )
        yield* record('backlog-start', ['backlog', 'start', docs, '--wait'], started.output, ids)

        const startJson = yield* mao('backlog', 'start', release, '--wait', '--json')
        assert.isTrue(startJson.success, startJson.output)
        const attempt = Schema.decodeUnknownSync(StartResult)(startJson.stdout)
        assert.strictEqual(attempt.item.id, release)
        assert.strictEqual(attempt.item.status, 'review')
        assert.strictEqual(attempt.reviewMode, 'human')
        assert.isAbove(attempt.threadId.length, 0)
        assert.isAbove(attempt.runId.length, 0)

        // Reconcile answers the report as its `--json` shape. It has no Text render spec in the harness catalog yet
        // (`plugins/mcp/src/harness-exposures.ts` names none for `backlog.reconcile`), so a person sees this JSON; the
        // recorded output is the `--json` one until that rendering lands.
        const reconciled = yield* mao('backlog', 'reconcile', '--json')
        assert.isTrue(reconciled.success, reconciled.output)
        const report = Schema.decodeUnknownSync(ReconcileReport)(reconciled.stdout)
        // Nothing failed, no lease ended, and no tracker is configured: reconcile settles the board and says so.
        assert.deepStrictEqual(report.runs, [])
        assert.deepStrictEqual(report.expired, [])
        assert.deepStrictEqual(report.sources, [])
        yield* record('backlog-reconcile', ['backlog', 'reconcile', '--json'], reconciled.output, ids)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Three items, nine in-process boots and one scripted attempt with its review gate.
    60_000,
  )
})
