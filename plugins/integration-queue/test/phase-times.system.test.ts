import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect, Fiber } from 'effect'
import type { IntegrationEntry } from '../src/contracts.ts'
import { integrationsEnqueue, integrationsList } from '../src/contracts.ts'
import { asThread, boot, collect, database, initRepo, platform, preparedThread } from './harness.ts'

/** The entries the queue stored for `thread`, read back through `integrations.list`: what a caller actually sees. */
const entriesOf = (kernel: KernelShape, thread: string) =>
  Effect.gen(function* () {
    const entries = yield* kernel.invoke(integrationsList, { thread, limit: 10 })

    return entries satisfies ReadonlyArray<IntegrationEntry>
  })

/** The one gate `phases.gates` names, or undefined: a single entry's landing runs one gate on its stack. */
const onlyGate = (entry: IntegrationEntry | undefined) => Object.keys(entry?.phases?.gates ?? {})[0]

/**
 * What a landing spent, phase by phase. Both ends of every duration read `Clock.currentTimeMillis`, and these tests run
 * on the test clock, which no real second moves: the durations are exactly 0, so the shape they take — which phases
 * ran, under which gate name, in which order — is what the assertions pin down, never a wall clock.
 */
describe('integration queue phase times', () => {
  it.effect(
    'a landed entry records how long it waited, rebased, gated and pushed',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database })
        const thread = yield* preparedThread(kernel, { root, title: 'phase times', file: 'a.txt', content: 'a\n', message: 'adds a.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        yield* Fiber.join(watched)

        const entry = (yield* entriesOf(kernel, thread.id))[0]
        assert.strictEqual(entry?.status, 'landed', 'the entry landed')
        assert.strictEqual(entry?.attempts, 1, 'the first claim is the first attempt')
        const phases = entry?.phases
        assert.isDefined(phases, 'a settled entry carries the phases it spent')
        // Enqueued and claimed at the same frozen instant: the queue wait is real and measurable, and 0 here.
        assert.strictEqual(phases?.queued, 0, 'the queue wait is recorded from the enqueue to the claim')
        assert.strictEqual(phases?.rebase, 0, 'the stack that put the entry on its base is recorded')
        assert.strictEqual(phases?.push, 0, 'the landing that moved the base is recorded')
        const gate = onlyGate(entry)
        assert.match(gate ?? '', /^gate:\d+$/u, 'the gate is named after the step the run journaled it as')
        assert.strictEqual(phases?.gates?.[gate ?? ''], 0, 'the gate run that passed the stack is recorded under that name')
        assert.isUndefined(phases?.parkedIn, 'a landed entry parked in no phase')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.effect(
    'an entry that conflicts in its rebase records that it parked there',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, batchSize: 1 })
        // Both edit README from the same base: the first lands, the second conflicts with it.
        const first = yield* preparedThread(kernel, { root, title: 'first', file: 'README.md', content: 'first\n', message: 'first edits README' })
        const second = yield* preparedThread(kernel, { root, title: 'second', file: 'README.md', content: 'second\n', message: 'second edits README' })

        // One collector for both: a second one would answer at once from the rows already settled.
        const watched = yield* collect(kernel, 2)
        yield* kernel.invoke(integrationsEnqueue, { thread: first.id }).pipe(withInvocation(asThread(first.id)))
        yield* kernel.invoke(integrationsEnqueue, { thread: second.id }).pipe(withInvocation(asThread(second.id)))
        const outcome = yield* Fiber.join(watched)

        const byThread = new Map([...outcome.latest.values()].map(entry => [entry.thread, entry]))
        assert.strictEqual(byThread.get(first.id)?.status, 'landed', 'the first thread landed')
        const parked = byThread.get(second.id)
        assert.strictEqual(parked?.status, 'conflicted', 'the second thread conflicts')
        assert.strictEqual(parked?.phases?.parkedIn, 'rebase', 'it parked in the rebase, not in a gate or a push')
        assert.strictEqual(parked?.phases?.queued, 0, 'the queue wait is still recorded')
        assert.strictEqual(parked?.phases?.rebase, 0, 'the rebase that conflicted is recorded, 0 ms on the test clock')
        assert.isUndefined(parked?.phases?.push, 'no landing ran, so no push is recorded')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.effect(
    'an entry a failing check refuses records that it parked in the gate',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        // The declared check looks for b.txt, which the thread never creates: the gate refuses the landing.
        const kernel = yield* boot({ filename: yield* database, declared: [{ id: 'has-b', command: '/bin/sh', args: ['-c', 'test -f b.txt'] }] })
        const thread = yield* preparedThread(kernel, { root, title: 'refused', file: 'a.txt', content: 'a\n', message: 'adds a.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        yield* Fiber.join(watched)

        const parked = (yield* entriesOf(kernel, thread.id))[0]
        assert.strictEqual(parked?.status, 'refused', 'the failing check refused the landing')
        assert.strictEqual(parked?.phases?.parkedIn, 'gates', 'it parked in the gate that refused it')
        assert.strictEqual(parked?.phases?.rebase, 0, 'the stack that preceded the gate is recorded')
        const gate = onlyGate(parked)
        assert.match(gate ?? '', /^gate:\d+$/u, 'the refusing gate is named after its journaled step')
        assert.strictEqual(parked?.phases?.gates?.[gate ?? ''], 0, 'its duration is recorded under that name')
        assert.isUndefined(parked?.phases?.push, 'the base never moved, so no push is recorded')
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})
