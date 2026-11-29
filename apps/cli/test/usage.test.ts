import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { runCliIn, scratch, withScript } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * A row the way Claude Code reports it: `input_tokens` is the uncached part, the cache reads are their own field, so a
 * prompt of 11 856 tokens arrives as 2 in and 11 854 cached. The scripted provider stores what a turn reports, which is
 * what makes this the shape to pin the printed rate against.
 */
const cachedScript = [{ text: ['ok'], usage: { inputTokens: 2, outputTokens: 5, cachedTokens: 11_854 } }]

describe('mao usage', () => {
  live(
    'prints the cache hit rate over the whole prompt: cache reads can never claim more than 100% of it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const file = yield* withScript(dirs, cachedScript)
        const turn = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['-p', 'reply with the word ok', '--yes'],
          env: file,
        })
        assert.isTrue(turn.success, turn.output)
        const usage = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['usage', '--by', 'thread'] })
        assert.isTrue(usage.success, usage.output)
        assert.match(usage.stdout, /\t2 in\t\d+ out\t11854 cached \(100% hit\)/u)
        assert.notInclude(usage.stdout, '592700%')
      }),
    60_000,
  )

  live(
    'reads the four breakdowns the owner asked for, and the project its thread belongs to',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const file = dirs.file('turns.json')
        yield* dirs.writeFile(file, JSON.stringify(cachedScript))
        // A thread created in a project: every call it records carries that project.
        const created = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'new', 'Charts', '--json'] })
        assert.isTrue(created.success, created.output)
        const thread = (JSON.parse(created.stdout) as { id: string }).id // SAFETY: `--json` prints the operation's `Thread`
        const turn = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['-p', 'reply with the word ok', '--yes'],
          // `-p` answers into $MAO_THREAD_ID, which is how a one-shot prompt runs on an existing thread.
          env: { MAOCODE_SCRIPTED_MODEL: file, MAO_THREAD_ID: thread },
        })
        assert.isTrue(turn.success, turn.output)

        for (const by of ['provider', 'account', 'model', 'project']) {
          const report = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['usage', '--by', by] })
          assert.isTrue(report.success, `${by}: ${report.output}`)
          assert.notInclude(report.stdout, 'no usage recorded yet')
        }
        // The provider and model are the scripted ones; the account is empty (the scripted provider bills directly).
        const byProvider = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['usage', '--by', 'provider'] })
        assert.match(byProvider.stdout, /^scripted\t/u)
        const byModel = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['usage', '--by', 'model'] })
        assert.match(byModel.stdout, /^scripted\/default\t/u)
        const byProject = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['usage', '--by', 'project'] })
        assert.include(byProject.stdout, dirs.project)
        // Filtering on a project that recorded nothing answers the empty line, never somebody else's rows.
        const elsewhere = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['usage', '--by', 'provider', '--project', '/nowhere'] })
        assert.isTrue(elsewhere.success, elsewhere.output)
        assert.include(elsewhere.stdout, 'no usage recorded yet')
      }),
    90_000,
  )
})
