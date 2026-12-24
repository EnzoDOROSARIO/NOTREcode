import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { skillbenchEstimate, skillbenchLeaderboard, skillbenchMatches, skillbenchRun } from '@notrecode/skill-bench/contracts'
import { Effect, Exit } from 'effect'
import { judge, judgeTurns, loads, notes, scratch, session, skillV1, timeout } from './bench-session.ts'

describe('skill bench council and lineup', () => {
  it.live(
    'judges a pair with a council by majority, and plays one match on several agents with a verdict and a board for each',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const v1 = yield* dirs.skill('v1', skillV1)
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [notes, loads] }, turns: judgeTurns },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const plan = { a: { dir: v1 }, b: 'none' as const, repeats: 1, dry: true, budgetMicros: 1, judge }
            const shown = yield* kernel.invoke(skillbenchEstimate, plan)

            const both = yield* kernel.invoke(skillbenchEstimate, { ...plan, judges: [judge] }).pipe(Effect.exit)
            assert.isTrue(Exit.isFailure(both), 'one judge or a council, never both')
            const { judge: _one, ...unjudged } = plan
            const council = { ...unjudged, judges: [judge, judge, judge] }
            const councilShown = yield* kernel.invoke(skillbenchEstimate, council)
            assert.strictEqual(councilShown.pairwiseMicros, shown.pairwiseMicros * 3, 'each judge compares every pair')
            const voted = yield* kernel.invoke(skillbenchRun, { ...council, acceptTotalMicros: councilShown.totalMicros })
            const ballot = voted.pairs[0]
            assert.deepStrictEqual(
              ballot?.votes?.map(vote => vote.pick),
              ['tie', 'tie', 'tie'],
              'every judge picks by position, so each calls a tie',
            )
            assert.strictEqual(ballot?.winner, 'tie')
            assert.match(ballot?.reason ?? '', /^3 of 3 judges called a tie/)
            assert.strictEqual(voted.judges?.length, 3, 'the match keeps its council, to be played again')

            const lineup = { ...plan, agents: [{}, { model: 'scripted/default' }] }
            const twice = yield* kernel.invoke(skillbenchEstimate, { ...plan, agents: [{}, {}] }).pipe(Effect.exit)
            assert.isTrue(Exit.isFailure(twice), 'an agent is in the lineup once')
            const mixed = yield* kernel.invoke(skillbenchEstimate, { ...lineup, model: 'scripted/default' }).pipe(Effect.exit)
            assert.isTrue(Exit.isFailure(mixed), 'a lineup or the single agent fields, never both')
            const lineupShown = yield* kernel.invoke(skillbenchEstimate, lineup)
            assert.deepStrictEqual([lineupShown.runs, lineupShown.pairwiseMicros], [8, shown.pairwiseMicros * 2], 'each agent plays every task on both sides')
            const across = yield* kernel.invoke(skillbenchRun, { ...lineup, acceptTotalMicros: lineupShown.totalMicros })
            assert.deepStrictEqual(
              across.agents?.map(agent => [agent.label, agent.a.runs, agent.b.runs]),
              [
                ['default model', 2, 2],
                ['scripted/default', 2, 2],
              ],
            )
            assert.deepStrictEqual([across.a.runs, across.b.runs, across.model], [4, 4, null], 'the sides pool every agent')
            assert.deepStrictEqual(
              across.pairs.map(each => each.agent),
              ['default model', 'scripted/default'],
              'a pair is one agent’s two runs',
            )
            const rows = yield* kernel.invoke(skillbenchMatches, {})
            assert.deepStrictEqual(rows[0]?.agents, ['default model', 'scripted/default'])
            assert.deepStrictEqual(rows.at(-1)?.agents, ['default model'], 'a one-agent match names its agent')
            const onOne = yield* kernel.invoke(skillbenchLeaderboard, { includeDry: true, agent: 'scripted/default' })
            assert.sameDeepMembers(
              onOne.map(row => [row.player, row.matches]),
              [
                [across.a.player, 1],
                ['none', 1],
              ],
              'one agent’s board counts only the matches played on it',
            )
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )
})
