import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { type CheckDefinition, checksGet, checksRun, RunTrigger } from '@notrecode/project-checks/contracts'
import { Effect, Fiber, Schema } from 'effect'
import { integrationsEnqueue } from '../src/contracts.ts'
import { asThread, boot, collect, database, initRepo, platform, preparedThread } from './harness.ts'

/**
 * A receipt says what asked for it. The queue's gate calls `checks.run` on its own — to land a batch, to refuse one and
 * to bisect a red — so reading every one of those receipts as `manual` hid the one thing a receipt is for: whether a
 * person ran the checks or a landing did. The queue is a trusted in-process caller (`service:integrations`, acting for
 * the person who enqueued), so its calls are labelled from that invocation alone; a person, an outside JSON payload or a
 * lookalike id can never relabel a run.
 */

/** The one check these suites declare: green, so the landing happens and its receipt is the only thing worth reading. */
const green: ReadonlyArray<CheckDefinition> = [{ id: 'test', command: '/bin/sh', args: ['-c', 'exit 0'] }]

/** Boots the queue with `green`, prepares a thread, enqueues it and waits for the entry to settle. */
const settleOne = Effect.gen(function* () {
  const { root } = yield* initRepo
  const kernel = yield* boot({ filename: yield* database, declared: green, batchSize: 1 })
  const thread = yield* preparedThread(kernel, { root, title: 'trigger', file: 't.txt', content: 't\n', message: 'adds t.txt' })
  const watched = yield* collect(kernel, 1)
  yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
  const outcome = yield* Fiber.join(watched)

  const entry = [...outcome.latest.values()][0]
  return { entry, kernel, thread }
})

/** One `checks.run` over the same selection the gate ran, as `invocation`, answered with the trigger it recorded. */
const triggerAs = (kernel: KernelShape, invocation: Invocation, thread: string) =>
  kernel.invoke(checksRun, { threadId: thread }).pipe(
    withInvocation(invocation),
    Effect.map(receipt => receipt.trigger),
  )

/** An invocation with `thread` in scope, built from the parts the label must not be read off. */
const caller = (input: { readonly id: string; readonly kind: 'human' | 'service'; readonly correlationId: string }, thread: string): Invocation => ({
  participant: { id: input.id, kind: input.kind },
  scope: { thread },
  correlationId: input.correlationId,
})

describe('integration queue (a receipt names its cause)', () => {
  it.live(
    "records the receipt its gate produced as the queue's own, on the revision it checked",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { entry, kernel, thread } = yield* settleOne
          const runId = entry?.checkRunId ?? ''
          assert.isNotEmpty(runId, `the landing names the receipt its gate left (${entry?.status ?? 'no entry'}: ${entry?.note ?? ''})`)
          const receipt = yield* kernel.invoke(checksGet, { threadId: thread.id, runId })
          assert.strictEqual(entry?.status, 'landed', entry?.note ?? undefined)
          assert.strictEqual(receipt.id, runId, 'the landing points at this receipt')
          assert.strictEqual(receipt.trigger, 'integration-queue', 'a receipt the queue gate produced says so')
          assert.strictEqual(receipt.by, 'service:integrations', 'the caller attribution is unchanged')
          assert.isNotNull(receipt.revision, 'the receipt names the revision the gate checked')
          assert.strictEqual(receipt.status, 'passed')
        }),
      ).pipe(Effect.provide(platform)),
    120_000,
  )

  it.live(
    'keeps a person a person, whatever id, kind or correlation they bring, and ignores a trigger in the payload',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { kernel, thread } = yield* settleOne
          // The same thread and the same selection the gate ran: only who asked differs, so only the label may differ.
          assert.strictEqual(yield* triggerAs(kernel, asThread(thread.id), thread.id), 'manual', 'a person running the checks is manual')
          assert.strictEqual(
            yield* triggerAs(kernel, caller({ id: 'service:integrations', kind: 'human', correlationId: 'integration:lookalike' }, thread.id), thread.id),
            'manual',
            'a person wearing the queue service id is still a person',
          )
          assert.strictEqual(
            yield* triggerAs(kernel, caller({ id: 'service:other', kind: 'service', correlationId: 'integration:lookalike' }, thread.id), thread.id),
            'manual',
            'another service is not the queue',
          )
          assert.strictEqual(
            yield* triggerAs(kernel, caller({ id: 'service:integrations', kind: 'service', correlationId: 'local' }, thread.id), thread.id),
            'manual',
            'the queue id outside a queue call is a lookalike',
          )
          // An outside caller's JSON cannot select the label either: `checks.run` has no such input.
          const encoded = yield* kernel.invokeEncoded(checksRun.id, { threadId: thread.id, trigger: 'integration-queue' })
          const decoded = yield* Schema.decodeUnknownEffect(Schema.Struct({ trigger: RunTrigger }))(encoded)
          assert.strictEqual(decoded.trigger, 'manual', 'a trigger in the payload is not read')
        }),
      ).pipe(Effect.provide(platform)),
    120_000,
  )
})
