import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { recordOutput, runCliIn, scratch } from './harness.ts'

const Board = Schema.fromJsonString(Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })) }))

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
})
