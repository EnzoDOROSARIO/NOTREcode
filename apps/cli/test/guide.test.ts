import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

// Three in-process `mao` boots, each loading the full CLI profile: 13 s on a machine at load average 40.
const boots = 60_000

describe('mao guide: where to start and how a profile layers', () => {
  live(
    'guide start names the setup command, guide profiles the profile commands, and the overview points at guide start',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        const start = yield* mao('guide', 'start')
        assert.isTrue(start.success, start.output)
        assert.include(start.stdout, 'mao setup')
        assert.include(start.stdout, 'mao -p "<prompt>"')
        assert.include(start.stdout, 'docs/start/quick-start.md')

        const profiles = yield* mao('guide', 'profiles')
        assert.isTrue(profiles.success, profiles.output)
        assert.include(profiles.stdout, 'mao profiles list')
        assert.include(profiles.stdout, 'defaults → installation → profile → project → thread')

        const overview = yield* mao('guide')
        assert.isTrue(overview.success, overview.output)
        assert.include(overview.stdout, 'mao guide start')
        assert.include(overview.stdout, 'Chapters: start overview threads')
      }),
    boots,
  )

  live(
    'guide mcp gives the copyable stdio setup command, the help page and the discovery method',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        const mcp = yield* mao('guide', 'mcp')
        assert.isTrue(mcp.success, mcp.output)
        assert.include(mcp.stdout, 'claude mcp add maocode -- mao mcp serve')
        assert.include(mcp.stdout, 'mao help mcp')
        assert.include(mcp.stdout, 'tools/list')
        assert.include(mcp.stdout, 'approval')

        const overview = yield* mao('guide')
        assert.isTrue(overview.success, overview.output)
        const chapterLine = overview.stdout.split('\n').find(line => line.startsWith('Chapters:')) ?? ''
        assert.include(chapterLine.split(' '), 'mcp')
      }),
    boots,
  )
})
