import { assert, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { improvePatterns, improveRecord, improveSignals, type PatternObservation } from '../src/contracts.ts'
import { patternKindOf } from '../src/patterns.ts'
import { makeSelfImprovePlugin } from '../src/plugin.ts'
import { database, inThread } from './harness.ts'
import { agent } from '@notrecode/kernel-test/invocation'

const cases: ReadonlyArray<{ good: PatternObservation; nearMiss: PatternObservation }> = [
  {
    good: { kind: 'wrong-landing', command: 'jj -R ../lead new', workspace: '../lead', ownWorkspace: '.' },
    nearMiss: { kind: 'wrong-landing', command: 'jj -R ../lead status', workspace: '../lead', ownWorkspace: '.' },
  },
  // Tonight: `cd <other> && jj new` moves the other workspace's @; a read-only `jj status` there is fine.
  {
    good: { kind: 'wrong-landing', command: 'cd ../lead && jj new', workspace: '../lead', ownWorkspace: '.' },
    nearMiss: { kind: 'wrong-landing', command: 'cd ../lead && jj log', workspace: '../lead', ownWorkspace: '.' },
  },
  {
    good: { kind: 'git-head-move', command: 'cd repo && git -C worktree reset --hard HEAD' },
    nearMiss: { kind: 'git-head-move', command: 'git fetch origin' },
  },
  {
    good: { kind: 'short-answer', stopReason: 'stop', briefSteps: 3, completedTodos: 0, filesChanged: 2 },
    nearMiss: { kind: 'short-answer', stopReason: 'interrupted', briefSteps: 3, completedTodos: 0, filesChanged: 2 },
  },
  // A short answer that closed every todo is a finished turn, not a stop: a completed turn is not friction.
  {
    good: { kind: 'short-answer', stopReason: 'stop', briefSteps: 4, completedTodos: 0, filesChanged: 1 },
    nearMiss: { kind: 'short-answer', stopReason: 'stop', briefSteps: 4, completedTodos: 4, filesChanged: 1 },
  },
  { good: { kind: 'budget-raise', before: 10, after: 11 }, nearMiss: { kind: 'budget-raise', before: 10, after: 9 } },
  {
    good: { kind: 'stale-expectation', claimedPassing: true, proof: 'failed' },
    nearMiss: { kind: 'stale-expectation', claimedPassing: true, proof: 'passed' },
  },
  {
    good: { kind: 'paused-goal', state: 'paused', reason: 'stalled' },
    nearMiss: { kind: 'paused-goal', state: 'paused', reason: 'requested' },
  },
  { good: { kind: 'failed-gate', exitCode: 1 }, nearMiss: { kind: 'failed-gate', exitCode: 0 } },
  { good: { kind: 'supervision', action: 'redispatch' }, nearMiss: { kind: 'supervision', action: 'status' } },
  {
    good: { kind: 'rework', failedRun: 'f1', successfulRun: 's1', sameTask: true },
    nearMiss: { kind: 'rework', failedRun: 'f1', successfulRun: 's1', sameTask: false },
  },
]

it('detects nine session patterns without mistaking near misses for evidence', () => {
  for (const item of cases) {
    assert.strictEqual(patternKindOf(item.good), item.good.kind)
    assert.isUndefined(patternKindOf(item.nearMiss))
  }
})

it.effect('keeps redacted patterns after their friction events are pruned, and filters the ledger', () =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([makeSelfImprovePlugin({ maxEvents: 10 })])
    const report = {
      kind: 'reported',
      key: 'session-vcs',
      excerpt: `ran a reset with ${'sk-'}syntheticNotARealToken123`,
      observation: { kind: 'git-head-move', command: 'git reset --hard' },
    } as const
    yield* kernel.invoke(improveRecord, report).pipe(withInvocation(inThread('a')))
    yield* kernel.invoke(improveRecord, { ...report, observation: { kind: 'failed-gate', exitCode: 1 } }).pipe(withInvocation(inThread('b')))
    yield* TestClock.adjust(1)
    yield* kernel.invoke(improveRecord, report).pipe(withInvocation(inThread('b')))
    yield* Effect.forEach(
      Array.from({ length: 11 }, (_, index) => `noise-${index}`),
      key => Effect.andThen(TestClock.adjust(1), kernel.invoke(improveRecord, { kind: 'reported', key, excerpt: 'unrelated' })),
      { discard: true },
    )
    const kept = (yield* kernel.invoke(improveSignals, {})).signals.map(signal => signal.key)
    assert.lengthOf(kept, 10, 'events prune at maxEvents')
    assert.notInclude(kept, 'session-vcs', 'the oldest signal goes first when every signal has one event')

    const result = yield* kernel.invoke(improvePatterns, { kind: 'git-head-move', limit: 1 })
    assert.deepStrictEqual(result.patterns, [
      { key: 'session-vcs', kind: 'git-head-move', hits: 2, threads: 2, samples: ['ran a reset with [redacted]', 'ran a reset with [redacted]'] },
    ])
    assert.deepStrictEqual((yield* kernel.invoke(improvePatterns, {})).patterns.map(pattern => pattern.kind).sort(), ['failed-gate', 'git-head-move'])
    assert.deepStrictEqual((yield* kernel.invoke(improvePatterns, { since: 2 })).patterns, [], 'since filters on the pattern, not the event')
    assert.deepStrictEqual((yield* kernel.invoke(improvePatterns, { kind: 'paused-goal' })).patterns, [])

    const tooMany = yield* Effect.flip(kernel.invokeEncoded(improvePatterns.id, { limit: 201 }))
    assert.strictEqual(tooMany._tag, 'InvalidInput')

    // The ledger is evidence a person reads: an agent acting for one may, a bare automation may not.
    const allowed = yield* kernel.invoke(improvePatterns, {}).pipe(withInvocation(inThread('a')))
    assert.strictEqual(allowed.patterns.length, 2)
    const denied = yield* Effect.flip(kernel.invoke(improvePatterns, {}).pipe(withInvocation(agent('cron', { correlationId: 'cron-1' }))))
    assert.strictEqual(denied._tag, 'ImproveRefused')
    assert.include(denied._tag === 'ImproveRefused' ? denied.hint : '', 'notre improve patterns')
  }).pipe(Effect.provide(database)),
)
