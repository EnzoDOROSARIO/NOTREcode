import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import {
  skillbenchEstimate,
  skillbenchLeaderboard,
  skillbenchLint,
  skillbenchLive,
  skillbenchMatch,
  skillbenchMatches,
  skillbenchRun,
} from '@notrecode/skill-bench/contracts'
import { Deferred, Effect, Exit, Fiber, Option, Stream } from 'effect'
import { judge, judgeTurns, loads, notes, scratch, session, skillV1, skillV2, timeout } from './bench-session.ts'

describe('skill bench', () => {
  it.live(
    'plays a dry match of a skill folder against no skill and two versions against each other, judges each pair in both orders, and ranks them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const v1 = yield* dirs.skill('v1', skillV1)
        const v2 = yield* dirs.skill('v2', skillV2)
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [notes, loads] }, turns: judgeTurns },
          Effect.gen(function* () {
            const kernel = yield* Kernel

            const linted = yield* kernel.invoke(skillbenchLint, { dir: v1 })
            assert.strictEqual(linted.name, 'demo')
            assert.isAbove(linted.score, 50)
            assert.deepStrictEqual(
              linted.findings.filter(finding => finding.severity === 'error'),
              [],
            )

            const same = yield* kernel.invoke(skillbenchEstimate, { a: { dir: v1 }, b: { dir: v1 }, budgetMicros: 1 }).pipe(Effect.exit)
            assert.isTrue(Exit.isFailure(same), 'a skill never plays itself')

            const plan = { a: { dir: v1 }, b: 'none' as const, repeats: 1, dry: true, budgetMicros: 1, judge }
            const shown = yield* kernel.invoke(skillbenchEstimate, plan)
            assert.deepStrictEqual([shown.tasks, shown.runs, shown.refusals], [['demo-notes', 'demo-loads'], 4, []])
            assert.isAbove(shown.pairwiseMicros, 0, 'the work task is judged pairwise: two calls, priced')
            const tooLow = yield* kernel.invoke(skillbenchRun, { ...plan, acceptTotalMicros: shown.totalMicros - 1 }).pipe(Effect.exit)
            assert.isTrue(Exit.isFailure(tooLow), 'a match above the accepted total never starts')

            // The live board, followed while the match plays: what the arena draws.
            const watched = yield* kernel.stream(skillbenchLive, {}).pipe(
              Stream.takeUntil(live => live?.phase === 'done' || live?.phase === 'failed'),
              Stream.runCollect,
              Effect.forkChild,
            )
            // The same match from a second runtime on this home, as the arena of a running server follows one a shell plays.
            const following = yield* Deferred.make<void>()
            const elsewhere = yield* session(
              { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [notes, loads] }, turns: judgeTurns },
              Effect.gen(function* () {
                const server = yield* Kernel
                return yield* server.stream(skillbenchLive, {}).pipe(
                  Stream.tap(() => Deferred.succeed(following, undefined)),
                  Stream.takeUntil(live => live?.phase === 'done' || live?.phase === 'failed'),
                  Stream.runCollect,
                )
              }),
            ).pipe(Effect.forkChild)
            yield* Deferred.await(following)
            const lift = yield* kernel.invoke(skillbenchRun, { ...plan, acceptTotalMicros: shown.totalMicros })
            const seen = [...(yield* Fiber.join(watched))]
            const last = seen.at(-1)
            const reached = yield* Fiber.join(elsewhere).pipe(Effect.timeoutOption('20 seconds'))
            assert.deepStrictEqual(
              Option.map(reached, boards => [...boards].at(-1)),
              Option.some(last),
              'a match played by one process ends on the board of every other',
            )
            assert.deepStrictEqual(
              [...new Set(seen.flatMap(live => (live === null ? [] : [live.phase])))],
              ['playing', 'judging', 'done'],
              'the board plays the runs, then judges, then ends',
            )
            assert.isTrue(
              seen.some(live => live?.phase === 'playing' && live.runs.running.length === 1),
              'the board shows the run in play',
            )
            assert.deepStrictEqual(last?.runs.done.map(run => run.player).toSorted(), [0, 0, 1, 1], 'every graded run lands on its side')
            assert.deepStrictEqual([last?.pairs.total, last?.pairs.done.map(pair => pair.winner), last?.matchId, last?.winner], [1, ['tie'], lift.id, null])
            assert.match(lift.a.player, /^demo@[0-9a-f]{8}$/)
            assert.strictEqual(lift.b.player, 'none')
            assert.deepStrictEqual([lift.a.source, lift.b.source], [v1, undefined], 'a side keeps what it was played from, for a rematch')
            assert.deepStrictEqual([lift.a.runs, lift.b.runs, lift.a.loaded, lift.b.loaded], [2, 2, 1, 0], 'only the side with the skill loads it')
            assert.deepStrictEqual(lift.triggers.a, { recall: 1, specificity: null, cases: 1 })
            assert.deepStrictEqual(lift.triggers.b, { recall: null, specificity: null, cases: 1 })
            assert.strictEqual(lift.pairs.length, 1, 'the trigger case is not judged pairwise')
            const pair = lift.pairs[0]
            assert.strictEqual(pair?.task, 'demo-notes')
            assert.strictEqual(pair?.winner, 'tie', 'a judge that always picks the first answer picks by position: a tie')
            assert.notStrictEqual(pair?.firstOrder, pair?.secondOrder)
            assert.strictEqual(lift.verdict, 'unclear', 'one pair decides nothing')
            assert.include(lift.summary, 'under three pairs')
            assert.isAbove(lift.judgeCostMicros, 0)
            assert.deepStrictEqual(yield* dirs.left, [], 'every scratch home is removed after its run')

            const versus = yield* kernel.invoke(skillbenchRun, {
              ...plan,
              b: { dir: v2 },
              acceptTotalMicros: (yield* kernel.invoke(skillbenchEstimate, { ...plan, b: { dir: v2 } })).totalMicros,
            })
            assert.notStrictEqual(versus.a.player, versus.b.player)
            assert.deepStrictEqual([versus.a.loaded, versus.b.loaded], [1, 1], 'both versions sit in one seat and both load')

            const listed = yield* kernel.invoke(skillbenchMatches, {})
            assert.deepStrictEqual(
              listed.map(row => row.id),
              [versus.id, lift.id],
              'newest first',
            )
            assert.deepStrictEqual(yield* kernel.invoke(skillbenchMatch, { id: lift.id }), lift, 'a match reads back whole')
            assert.deepStrictEqual(yield* kernel.invoke(skillbenchMatch, {}), versus, 'no id reads the latest')

            assert.deepStrictEqual(yield* kernel.invoke(skillbenchLeaderboard, {}), [], 'dry matches stay off the board unless asked')
            const board = yield* kernel.invoke(skillbenchLeaderboard, { includeDry: true })
            assert.sameMembers(
              board.map(row => row.player),
              [lift.a.player, 'none', versus.b.player],
            )
            assert.strictEqual(board.find(row => row.player === lift.a.player)?.matches, 2)
            assert.deepStrictEqual(
              [lift.a.player, versus.b.player, 'none'].map(player => board.find(row => row.player === player)?.version),
              [1, 2, undefined],
              'a skill’s versions are numbered by the first match each played',
            )
            const first = board.find(row => row.player === lift.a.player)
            assert.deepStrictEqual(
              first?.recent?.map(entry => [entry.match, entry.result]),
              [
                [versus.id, 'open'],
                [lift.id, 'open'],
              ],
              'newest first; a dry match settles nothing',
            )
            assert.closeTo(
              (first?.recent ?? []).reduce((total, entry) => total + entry.change, 0),
              (first?.rating ?? 0) - 1_000,
              1e-9,
              'its matches’ changes add up to its rating',
            )
            assert.deepStrictEqual([listed[0]?.scoreDeltaLow, listed[0]?.scoreDeltaHigh], [versus.scoreDeltaLow, versus.scoreDeltaHigh])
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )
})
