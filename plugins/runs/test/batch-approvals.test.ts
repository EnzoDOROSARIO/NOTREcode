import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { awaitApproval, runKind } from '../src/authoring.ts'
import { runsDecideMany, runsGet, runsStart } from '../src/index.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

/**
 * Several pending approvals answered in one call: each item still binds to the call the person read (its digest), so a
 * stale digest refuses that item and changes nothing for it while the other items record.
 */

const requestPlugin = definePlugin({
  id: 'fixture-request',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: 'fixture.request',
      description: 'Parks on one approval bound to a tool call request.',
      input: Schema.Struct({ command: Schema.String }),
      output: Schema.Struct({ by: Schema.String }),
      run: input =>
        awaitApproval(`the agent wants to run ${input.command}`, {
          key: 'call',
          request: { tool: 'shell.run', input: { command: input.command }, cwd: '/work/app', agent: 'builder' },
        }),
    }),
  ]),
})

describe('runs.decideMany', () => {
  it.effect('answers several approvals at once, refusing only the item whose digest no longer matches', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const kernel = yield* bootKernel({ db: dirs.db, plugins: [requestPlugin] })
        const first = yield* kernel.invoke(runsStart, { kind: 'fixture.request', input: { command: 'deploy one' }, runId: 'r1' })
        const second = yield* kernel.invoke(runsStart, { kind: 'fixture.request', input: { command: 'deploy two' }, runId: 'r2' })
        assert.strictEqual(first.state, 'waitingApproval')
        assert.strictEqual(second.state, 'waitingApproval')
        const digestOf = (runId: string) => Effect.map(kernel.invoke(runsGet, { runId }), detail => detail.pendingApproval?.request?.digest ?? 'missing')
        const firstDigest = yield* digestOf('r1')
        const result = yield* kernel.invoke(runsDecideMany, {
          decisions: [
            { runId: 'r1', kind: 'approve', request: firstDigest },
            { runId: 'r2', kind: 'approve', request: 'stale-digest' },
          ],
        })
        const [approved, refused] = result.outcomes
        assert.strictEqual(approved?._tag, 'Answered')
        assert.strictEqual(approved?._tag === 'Answered' ? approved.run.state : '', 'completed', 'the matching digest records its approval')
        assert.strictEqual(refused?._tag, 'Refused')
        assert.strictEqual(refused?._tag === 'Refused' ? refused.tag : '', 'ApprovalChanged')
        assert.strictEqual(refused?._tag === 'Refused' ? refused.runId : '', 'r2')
        assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'r2' })).state, 'waitingApproval', 'the stale item recorded nothing')
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.effect('rejects several pending approvals at once with the reason each carries', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const kernel = yield* bootKernel({ db: dirs.db })
        yield* kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: dirs.file, lines: ['deploy one'] }, runId: 'r1' })
        yield* kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: dirs.file, lines: ['deploy two'] }, runId: 'r2' })
        const result = yield* kernel.invoke(runsDecideMany, {
          decisions: [
            { runId: 'r1', kind: 'reject', reason: 'not today' },
            { runId: 'r2', kind: 'reject', reason: 'not today' },
          ],
        })
        assert.deepStrictEqual(
          result.outcomes.map(outcome => [outcome._tag, outcome._tag === 'Answered' ? outcome.kind : outcome.tag]),
          [
            ['Answered', 'reject'],
            ['Answered', 'reject'],
          ],
        )
        const after = yield* kernel.invoke(runsGet, { runId: 'r1' })
        assert.strictEqual(after.state, 'failed')
        assert.include(after.reason ?? '', 'not today')
      }),
    ).pipe(Effect.provide(platform)),
  )
})
