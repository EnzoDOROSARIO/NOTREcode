import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { writeFixtureHome } from '../../../plugins/sessions/test/fixtures.ts'
import { recordOutput, runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('mao sessions', () => {
  live(
    'sources start disabled; enable, index, search, show and import work on the fixture home',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* writeFixtureHome(dirs.home)
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const replace = [
          [dirs.home, '<home>'],
          [dirs.project, '<project>'],
        ] as const

        const before = yield* mao(['sessions', 'sources'])
        assert.isTrue(before.success, before.output)
        assert.match(before.stdout, /^claude\tdisabled\t0 sessions\tnever indexed$/m)
        assert.match(before.stdout, /^maocode\tenabled\t/m)

        for (const source of ['claude', 'codex', 'opencode', 'pi']) assert.isTrue((yield* mao(['sessions', 'enable', source])).success)
        const indexed = yield* mao(['sessions', 'index'])
        assert.include(indexed.stdout, 'scanned 4 · indexed 4 · unchanged 0 · removed 0 · unsupported 1 · failed 0')
        const again = yield* mao(['sessions', 'index'])
        assert.include(again.stdout, 'scanned 4 · indexed 0 · unchanged 4')

        const search = yield* mao(['sessions', 'search', 'login cookie'])
        assert.match(search.stdout, /^claude:claude-1\t.*\tFlaky login$/m)
        assert.isBelow(search.stdout.indexOf('claude:claude-1'), search.stdout.indexOf('codex:codex-1'))

        const show = yield* mao(['sessions', 'show', 'claude:claude-1'])
        assert.include(show.stdout, '[REDACTED:api-key]')
        assert.notInclude(show.stdout, 'sk-ant-abcdefghij')

        const imported = yield* mao(['sessions', 'import', 'codex:codex-1'])
        assert.match(imported.stdout, /^imported codex:codex-1 as thread \S+: Add rate limiting to the login endpoint$/m)

        const json = yield* mao(['sessions', 'search', 'rollbacks', '--json'])
        assert.strictEqual(JSON.parse(json.stdout).hits[0].session.id, 'pi:pi-1')

        yield* recordOutput({ name: 'sessions-sources', command: 'mao sessions sources', text: before.output, replace })
        yield* recordOutput({ name: 'sessions-index', command: 'mao sessions index', text: indexed.output, replace })
        yield* recordOutput({ name: 'sessions-search', command: "mao sessions search 'login cookie'", text: search.output, replace })
        yield* recordOutput({ name: 'sessions-show', command: 'mao sessions show claude:claude-1', text: show.output, replace })
        const threadId = /as thread (\S+):/u.exec(imported.stdout)?.[1] ?? '<thread>'
        yield* recordOutput({
          name: 'sessions-import',
          command: 'mao sessions import codex:codex-1',
          text: imported.output,
          replace: [...replace, [threadId, '<thread>']],
        })
      }),
    20_000,
  )
})
