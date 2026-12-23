import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { operations as runsOperations, runsReconcile } from '@notrecode/runs/contracts'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Schedule } from 'effect'
import { SqlClient } from 'effect/sql'
import { integrationsCancel, integrationsEnqueue, integrationsList, isSettled } from '../src/contracts.ts'
import { makeEntryStore, migrations } from '../src/store.ts'
import { asThread, boot, database, initRepo, jj, platform, preparedThread } from './harness.ts'

type EntryStore = ReturnType<typeof makeEntryStore>

/** The instant the simulated claim is taken at: a fixed one, since the claim's own clock is not what this file proves. */
const claimedAt = 1_700_000_000_000

/**
 * The queue's own store, on its own connection to `filename`: what a process that died left behind is a batch row and a
 * `running` entry, and this writes them the way that process would have.
 */
const withStore = <A, E>(filename: string, body: (store: EntryStore) => Effect.Effect<A, E>) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* migrate({ plugin: 'integration-queue', migrations })
      return yield* body(makeEntryStore(yield* SqlClient.SqlClient))
    }).pipe(Effect.provide(SqlitePlatform.node({ filename }))),
  )

/**
 * Waits on the rows themselves until no entry of `thread` is in flight: the boot recovery is a fiber, so the test waits
 * on its effect (a poll of the real table) instead of sleeping.
 */
const untilSettled = (kernel: KernelShape, thread: string) =>
  kernel.invoke(integrationsList, { thread }).pipe(
    Effect.flatMap(entries =>
      entries.length > 0 && entries.every(entry => isSettled(entry.status)) ? Effect.succeed(entries) : Effect.fail('still in flight' as const),
    ),
    Effect.retry({ schedule: Schedule.spaced('25 millis'), times: 600 }),
  )

/** The entries a paused boot reads back for one thread: what the queue recorded, and the target a claim is keyed on. */
const queuedUnder = (filename: string, thread: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const kernel = yield* boot({ filename, paused: true })
      return yield* kernel.invoke(integrationsList, { thread })
    }).pipe(Effect.provide(platform)),
  )

/** A thread prepared and queued on a paused kernel: nothing claims it, so the test writes what the claim looks like. */
const queuedThread = (input: { readonly filename: string; readonly root: string; readonly title: string; readonly file: string; readonly message: string }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const kernel = yield* boot({ filename: input.filename, paused: true })
      const prepared = yield* preparedThread(kernel, { ...input, content: `${input.title}\n` })
      yield* kernel.invoke(integrationsEnqueue, { thread: prepared.id }).pipe(withInvocation(asThread(prepared.id)))

      return prepared.id
    }).pipe(Effect.provide(platform)),
  )

describe('integration queue recovery without a second restart', () => {
  it.live(
    'a driver that died mid-landing settles its row with the recovery, releases the target, and the entry queued behind it lands',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const filename = yield* database
        const first = yield* queuedThread({ filename, root, title: 'stranded', file: 'a.txt', message: 'first lands a.txt' })
        const second = yield* queuedThread({ filename, root, title: 'behind', file: 'b.txt', message: 'second adds b.txt' })
        const stranded = (yield* queuedUnder(filename, first))[0]
        assert.strictEqual(stranded?.status, 'queued', 'the entry waits in the queue')

        // What a process killed between the claim and the journal write leaves: a claimed batch, a `running` entry with a
        // run id no journal holds, and a second entry queued behind it on the same target.
        yield* withStore(filename, store =>
          Effect.gen(function* () {
            const claimed = yield* store.claimBatch(stranded?.target ?? '', 1, claimedAt)
            assert.deepStrictEqual(
              claimed.map(entry => entry.id),
              [stranded?.id ?? ''],
              'the claim takes the oldest entry only',
            )
            yield* store.setRunIds([stranded?.id ?? ''], 'integration:stranded:1')
          }),
        )

        const kernel = yield* boot({ filename })
        const settled = yield* untilSettled(kernel, first)
        assert.strictEqual(settled[0]?.status, 'failed', 'the stranded row is settled, not left running')
        assert.include(settled[0]?.note ?? '', 'notre integrations enqueue', 'the row names the command that lands it again')

        const behind = yield* untilSettled(kernel, second)
        assert.strictEqual(behind[0]?.status, 'landed', 'the entry queued behind it still lands, without another restart')
        const log = yield* jj(command, ['log', '--no-graph', '-r', '::main', '-T', 'description.first_line() ++ "\n"'], root)
        assert.include(log, 'second adds b.txt')
        assert.notInclude(log, 'first lands a.txt', 'the abandoned landing never replays its body into the base')
        assert.strictEqual(log.split('\n').filter(line => line === 'second adds b.txt').length, 1, 'the landed revision is there once, never twice')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a claim with no run yet is settled failed at boot, with the command that enqueues the thread again',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const filename = yield* database
        const thread = yield* queuedThread({ filename, root, title: 'claim gap', file: 'c.txt', message: 'adds c.txt' })
        const listed = yield* queuedUnder(filename, thread)
        yield* withStore(filename, store => store.claimBatch(listed[0]?.target ?? '', 1, claimedAt))

        const kernel = yield* boot({ filename })
        const settled = yield* untilSettled(kernel, thread)
        assert.strictEqual(settled[0]?.status, 'failed', 'a claim that never started a run settles failed')
        assert.include(settled[0]?.note ?? '', 'notre integrations enqueue')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'cancel on a running entry whose driver is gone settles it cancelled, without waiting for another boot',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const filename = yield* database
        const thread = yield* queuedThread({ filename, root, title: 'cancelled', file: 'd.txt', message: 'adds d.txt' })
        const listed = yield* queuedUnder(filename, thread)
        // The claim a killed process left: the entry is `running`, and no journal row holds its run id.
        yield* withStore(filename, store =>
          Effect.gen(function* () {
            yield* store.claimBatch(listed[0]?.target ?? '', 1, claimedAt)
            yield* store.setRunIds([listed[0]?.id ?? ''], 'integration:cancelled:1')
          }),
        )

        const kernel = yield* boot({ filename, paused: true })
        const cancelled = yield* kernel.invoke(integrationsCancel, { id: listed[0]?.id ?? '' })
        assert.strictEqual(cancelled.status, 'cancelled', 'a cancel advances a row whose driver is gone')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'the queue reconciler is private, and refuses a caller that is not the queue owning a stranded run',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const filename = yield* database
        const thread = yield* queuedThread({ filename, root, title: 'private', file: 'e.txt', message: 'adds e.txt' })
        // Nothing a caller names drives a run: `runs.reconcile` reads the journal and answers that there is no such run.
        const kernel = yield* boot({ filename, paused: true })
        const refused = yield* Effect.flip(kernel.invoke(runsReconcile, { runId: 'integration:none:1', thread, project: root }))
        assert.strictEqual(refused._tag, 'RunNotFound', 'an unrelated caller cannot reconcile a run by naming it')
        // And it is not a channel: `notre ops list`, the CLI commands and the MCP tools are generated from this list.
        assert.isFalse(
          runsOperations.some(operation => operation.id === runsReconcile.id),
          'the reconciler stays out of the exposed operations',
        )
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})
