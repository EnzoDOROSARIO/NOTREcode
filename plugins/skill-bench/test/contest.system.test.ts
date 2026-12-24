import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { skillbenchDraft, skillbenchEstimate, skillbenchLive, skillbenchMatch, skillbenchMatches, skillbenchRun } from '@notrecode/skill-bench/contracts'
import { Effect, Exit, FileSystem, Stream } from 'effect'
import { judge, judgeTurns, notes, scratch, session, skillV1, skillV2, timeout } from './bench-session.ts'

describe('skill bench contest', () => {
  it.live(
    'plays three skills on the same tasks in one contest: each once, every two judged, ranked, and each duel kept as a match',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const v1 = yield* dirs.skill('v1', skillV1)
        const v2 = yield* dirs.skill('v2', skillV2)
        yield* session(
          { home: dirs.home, evals: { scratchRoot: dirs.runs, tasks: [notes] }, turns: judgeTurns },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const plan = { a: { dir: v1 }, b: { dir: v2 }, more: ['none' as const], repeats: 1, dry: true, budgetMicros: 1, judge }
            const twice = yield* kernel.invoke(skillbenchEstimate, { ...plan, more: [{ dir: v1 }] }).pipe(Effect.exit)
            assert.isTrue(Exit.isFailure(twice), 'no skill plays a contest twice')

            const shown = yield* kernel.invoke(skillbenchEstimate, plan)
            assert.deepStrictEqual([shown.runs, shown.duels, shown.comparisons, shown.refusals], [3, 3, 6, []], 'three runs, not one pair of runs per duel')

            const top = yield* kernel.invoke(skillbenchRun, { ...plan, acceptTotalMicros: shown.totalMicros })
            const contest = top.contest
            assert.isDefined(contest)
            assert.strictEqual(contest.ranking.length, 3)
            assert.deepStrictEqual(
              contest.ranking.map(each => each.runs),
              [1, 1, 1],
              'each skill ran once, whatever its number of duels',
            )
            assert.isNull(contest.winner, 'one pair a duel decides nothing')
            const listed = yield* kernel.invoke(skillbenchMatches, {})
            assert.sameMembers(
              listed.map(row => row.id),
              contest.duels.map(duel => duel.id),
            )
            assert.deepStrictEqual(
              listed.map(row => row.contest),
              contest.duels.map(() => ({ id: contest.id, players: 3 })),
            )
            for (const duel of contest.duels) assert.deepStrictEqual((yield* kernel.invoke(skillbenchMatch, { id: duel.id }))?.contest, contest)
            assert.deepStrictEqual(yield* kernel.invoke(skillbenchMatch, {}), top, 'the duel of the top two is the latest match')

            const live = yield* kernel.stream(skillbenchLive, {}).pipe(Stream.runHead)
            const seen = live._tag === 'Some' ? live.value : null
            assert.deepStrictEqual([seen?.players.length, seen?.runs.done.length, seen?.pairs.done.length, seen?.matchId], [3, 3, 3, top.id])
            assert.deepStrictEqual(yield* dirs.left, [], 'every scratch home is removed after its run')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'drafts tasks and trigger cases from a skill into files for review, never overwriting one, and a match then finds them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const v1 = yield* dirs.skill('v1', skillV1)
        const drafted = JSON.stringify({
          tasks: [{ id: 'Note 1.2', title: 'Release note', prompt: 'Write the 1.2 release note.', rubric: 'Has a summary line.\nOne bullet per change.' }],
          triggers: [
            { id: 'ask', prompt: 'Can you write up what changed for 1.2?', load: true },
            { id: 'other', prompt: 'What is a semver?', load: false },
          ],
        })
        yield* session(
          // An open project nobody trusted: drafts go to the installation, where evals loads them.
          { home: dirs.home, project: dirs.project, evals: { scratchRoot: dirs.runs, tasks: [] }, turns: [{ text: [`Here it is:\n${drafted}`] }] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const input = { source: { dir: v1 }, model: 'scripted/default', budgetMicros: 1_000_000 }

            const cheap = yield* kernel.invoke(skillbenchDraft, { ...input, budgetMicros: 1 }).pipe(Effect.exit)
            assert.isTrue(Exit.isFailure(cheap), 'a draft over its budget never calls the model')

            const first = yield* kernel.invoke(skillbenchDraft, input)
            assert.deepStrictEqual(
              first.written.map(each => [each.id, each.kind]),
              [
                ['skill-demo-note-1-2', 'task'],
                ['skill-demo-loads-ask', 'trigger'],
                ['skill-demo-skips-other', 'no-trigger'],
              ],
            )
            assert.isAbove(first.costMicros, 0)
            const file = first.written[0]?.file ?? ''
            assert.isTrue(file.startsWith(dirs.home), `an untrusted project gets no drafts: ${file}`)
            assert.include(yield* fs.readFileString(file), '"type": "judge"')

            const again = yield* kernel.invoke(skillbenchDraft, input)
            assert.deepStrictEqual([again.written, again.skipped.length], [[], 3], 'a second draft skips every file that exists')

            const shown = yield* kernel.invoke(skillbenchEstimate, { a: { dir: v1 }, repeats: 1, dry: true, budgetMicros: 1 })
            assert.sameMembers(
              [...shown.tasks],
              ['skill-demo-note-1-2', 'skill-demo-loads-ask', 'skill-demo-skips-other'],
              'the drafted files are the match’s tasks',
            )
            assert.include(shown.refusals.join('\n'), 'judge', 'the drafted task is judged, so the match needs a judge')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )
})
