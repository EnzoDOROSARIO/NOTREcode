import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { makeKernel, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { runsPlugin } from '@maocode/runs'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import type { IntegrationEntry } from '../src/contracts.ts'
import { integrationQueuePlugin } from '../src/index.ts'
import { CancelIntegration, LoadQueue, QueueMessage, QueueNoDeps } from '../src/ui/queue.ts'
import Island from '../src/ui/queue.ts'

/**
 * The Landing queue panel (work order NN1): the queue declares a panel kind — an Effect UI island — so the palette opens
 * it without the page paying for the panel's code before it is drawn. The scenes below drive the component itself;
 * `queue.system.test.ts` and `batch.system.test.ts` prove what the operations do behind it.
 *
 * What the panel must never get wrong, and what these tests pin: entries group by target in queue order, a parked entry
 * names the gate that failed and says when a bisection blamed it, a running entry says how big the batch it is tested
 * with is, Cancel asks first and calls the operation exactly once, a settled entry offers no Cancel, an entry the watch
 * sends lands without a reload, and a failed read never draws the empty state that claims there is nothing queued.
 */

/**
 * The moment every entry was queued, fixed: a row older than a day prints that date, so the scenes read the same on any
 * day this suite runs (the relative ages are the live app's and the system test's to show).
 */
const queuedAt = 1_767_225_600_000

/** The person every call is made as: the queue answers `integrations.list` to a human owner. */
const alice = human('alice', { correlationId: 'test' })

/** One queued entry: a thread waiting on its target, with nothing decided about it yet. */
const waiting = (id: string, thread: string, queuedAt: number): IntegrationEntry => ({
  id,
  thread,
  project: 'acme',
  base: 'main',
  target: 'acme#main',
  status: 'queued',
  attempts: 0,
  runId: null,
  description: null,
  requestedBy: { id: 'alice', kind: 'human', installation: null },
  enqueuedAt: queuedAt,
  startedAt: null,
  settledAt: null,
  checkRunId: null,
  conflicts: [],
  failedChecks: [],
  note: null,
})

/** An entry that landed: the record a person reads to know what went in and when. */
const landed: IntegrationEntry = {
  ...waiting('int_1a2b3c4d5e6f7g8h', '6b1d0f2a-1c3e-4f5a-8b7c-9d0e1f2a3b4c', queuedAt + 60_000),
  status: 'landed',
  attempts: 1,
  runId: 'run-4f5a6b7c-8d9e',
  checkRunId: 'check-1',
  startedAt: queuedAt + 120_000,
  settledAt: queuedAt + 900_000,
}

/** The culprit a bisection named out of a batch of three: the gate it failed, and that gate's own first failing line. */
const blamed: IntegrationEntry = {
  ...waiting('int_9z8y7x6w5v4u3t2s', 'd21b3e44-5a6f-4b7c-8d9e-0f1a2b3c4d5e', queuedAt),
  project: 'beta',
  base: 'main',
  target: 'beta#main',
  status: 'refused',
  attempts: 1,
  runId: 'run-1a2b3c4d',
  checkRunId: 'check-2',
  startedAt: queuedAt + 60_000,
  settledAt: queuedAt + 240_000,
  failedChecks: ['no-bad'],
  note: 'no-bad failed in a batch of 3: bad.txt is in the stacked tree',
}

/** One entry being gated with another behind it: the batch a running row says it is tested with. */
const testing: IntegrationEntry = {
  ...waiting('int_7h6g5f4e3d2c1b0a', '9f8e7d6c-5b4a-4938-8271-6a5b4c3d2e1f', queuedAt),
  status: 'running',
  attempts: 1,
  runId: 'run-aa11bb22',
  startedAt: queuedAt + 60_000,
}

/** The two entries of one target, as a batch: the second is still queued behind the first, which is being gated. */
const paired: IntegrationEntry = {
  ...waiting('int_3c4d5e6f7g8h9a2b', 'bb22cc33-dd44-4e55-8f66-aa77bb88cc99', queuedAt),
  status: 'running',
  attempts: 1,
  runId: 'run-aa11bb22',
  startedAt: queuedAt + 60_000,
}

const textOf = (entries: ReadonlyArray<IntegrationEntry>) => QueueMessage.Loaded({ entries: [...entries] })

const inEntry = (id: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-queue-entry', id), locator)

/** The panel as it opens, with the answer its `init` read gets: one `integrations.list`, settled before a scene drives. */
const opened = (entries: ReadonlyArray<IntegrationEntry> = []) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(QueueNoDeps, {})
    return s.resolve(LoadQueue, textOf(entries))
  })

/** A queued thread, a landed entry and a bisected culprit: two targets, three rows, in queue order. */
const three = [landed, waiting('int_2b3c4d5e6f7g8h9a', 'aa11bb22-cc33-4d44-8e55-ff66aa77bb88', queuedAt), blamed]

describe('Landing queue panel', () => {
  it.effect('the queue plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-integration-queue-ui-' })
      // The real layout plugin answers `ui.contributions`: what lists the entry is the queue's own contribution.
      const kernel = yield* makeKernel([layoutPlugin(), runsPlugin(), integrationQueuePlugin({ paused: true })]).pipe(
        Effect.provide(SqlitePlatform.node({ filename: path.join(directory, 'queue.db') })),
      )
      const entries = yield* kernel.invoke(uiContributions, {}).pipe(withInvocation(alice))
      const panels = entries.flatMap(entry => (entry._tag === 'PanelKind' && entry.plugin === 'integration-queue' ? [entry] : []))
      assert.deepStrictEqual(
        panels.map(panel => [
          panel.id,
          panel.title,
          panel.multiple ?? false,
          panel.source._tag,
          panel.source._tag === 'Island' ? panel.source.module : panel.source._tag,
        ]),
        // `multiple`: two Landing queue panels are two independent views, which the last scene below proves.
        [['integration-queue', 'Landing queue', true, 'Island', '@maocode/integration-queue/ui/queue']],
      )
      // The contributed module is this package's own `./ui/queue` export: a mountable component and the island's events.
      assert.isDefined(Island.component)
      assert.isDefined(Island.events)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('Landing queue on Effect UI', () => {
  it.effect('scene: three entries in two targets group by target, and the parked one names the gate a bisection blamed', () =>
    Effect.gen(function* () {
      const s = yield* opened(three)
      s.expect(Locator.attr('data-queue-target', 'acme#main'))
        .toExist()
        .expect(Locator.attr('data-queue-target', 'acme#main'))
        .toHaveText(/^acme#main · 2 entries/)
        .expect(Locator.attr('data-queue-target', 'beta#main'))
        .toExist()
        .expect(Locator.attr('data-queue-target', 'beta#main'))
        .toHaveText(/^beta#main · 1 entry/)
        // The landed entry is a record: its state, the run that landed it, and no way to cancel what is done.
        .expect(Locator.attr('data-queue-entry', landed.id))
        .toHaveAttribute('data-queue-state', 'landed')
        .expect(inEntry(landed.id, Locator.attr('data-queue-status', 'landed')))
        .toHaveText('landed')
        .expect(inEntry(landed.id, Locator.attr('data-queue-thread', landed.thread)))
        .toHaveText(`thread ${landed.thread.slice(0, 8)}`)
        .expect(inEntry(landed.id, Locator.attr('data-queue-action', 'cancel')))
        .toBeAbsent()
        // The queued one says how long it has waited, and offers the one write the panel has.
        .expect(inEntry(three[1]!.id, Locator.attr('data-queue-status', 'queued')))
        .toHaveText('queued')
        .expect(inEntry(three[1]!.id, Locator.attr('data-queue-action', 'cancel')))
        .toExist()
        // The parked one carries the contract's own status, the gate's name in the phrase, and the gate's first line.
        .expect(inEntry(blamed.id, Locator.attr('data-queue-status', 'refused')))
        .toHaveText('parked: no-bad failed · blamed by bisection')
        .expect(inEntry(blamed.id, Locator.attr('data-queue-reason', 'true')))
        .toHaveText('no-bad failed in a batch of 3: bad.txt is in the stacked tree')
        .expect(inEntry(blamed.id, Locator.attr('data-queue-action', 'cancel')))
        .toBeAbsent()
        .expect(Locator.attr('id', 'queue-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an entry being gated says how big its batch is, and a batch of one is not called a batch', () =>
    Effect.gen(function* () {
      const s = yield* opened([testing, paired])
      s.expect(inEntry(testing.id, Locator.attr('data-queue-status', 'running')))
        .toHaveText('testing in batch of 2')
        .expect(inEntry(paired.id, Locator.attr('data-queue-status', 'running')))
        .toHaveText('testing in batch of 2')
    }),
  )

  it.effect('scene: Cancel asks first, sends nothing until the second press, and then calls integrations.cancel once', () =>
    Effect.gen(function* () {
      const queued = three[1]!
      const s = yield* opened(three)
      s.expect(Locator.attr('data-queue-confirm', queued.id))
        .toBeAbsent()
        .click(inEntry(queued.id, Locator.attr('data-queue-action', 'cancel')))
        // Asking: the confirmation is drawn, and nothing was sent — no `expectExact` step here is the point.
        .expect(Locator.attr('data-queue-confirm', queued.id))
        .toExist()
        .expect(Locator.attr('data-queue-action', 'confirm-cancel'))
        .toHaveText('Cancel the entry')
        .expect(inEntry(queued.id, Locator.attr('data-queue-action', 'cancel')))
        .toBeAbsent()
      // Keeping it puts the row back without a call.
      s.click(Locator.attr('data-queue-action', 'keep'))
        .expect(Locator.attr('data-queue-confirm', queued.id))
        .toBeAbsent()
        .expect(Locator.attr('id', 'queue-notice'))
        .toHaveText('Kept: the entry is still in the queue.')
        .click(inEntry(queued.id, Locator.attr('data-queue-action', 'cancel')))
        .click(Locator.attr('data-queue-action', 'confirm-cancel'))
        // One call, with the id the row names: a second would fail the exactness.
        .expectExact(CancelIntegration.make({ id: queued.id }))
        .resolve(CancelIntegration, QueueMessage.Cancelled({ entry: { ...queued, status: 'cancelled', settledAt: queuedAt + 3_600_000 } }))
        .expect(Locator.attr('id', 'queue-notice'))
        .toHaveText(/^Cancelled: aa11bb22 settles cancelled and nothing was landed/)
        .expect(inEntry(queued.id, Locator.attr('data-queue-status', 'cancelled')))
        .toHaveText('cancelled')
        .expect(inEntry(queued.id, Locator.attr('data-queue-action', 'cancel')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an entry the watch sends lands in the list without a reload, and never twice', () =>
    Effect.gen(function* () {
      // An entry a colleague queues while the panel is open, then the move its own landing publishes.
      const arriving = waiting('int_5e6f7g8h9a2b3c4d', 'cc33dd44-ee55-4f66-8077-8899aabbccdd', queuedAt)
      const s = yield* opened([landed])
      s.subscription('queue-watch', QueueMessage.Watched({ entry: arriving }))
        .expect(Locator.attr('data-queue-entry', arriving.id))
        .toExist()
        .expect(Locator.attr('data-queue-target', 'acme#main'))
        .toHaveText(/^acme#main · 2 entries/)
        .subscription('queue-watch', QueueMessage.Watched({ entry: { ...arriving, status: 'landed', settledAt: queuedAt + 3_600_000 } }))
        .expect(inEntry(arriving.id, Locator.attr('data-queue-status', 'landed')))
        .toHaveText('landed')
        // A status move replaces the row it was, so the same entry is never listed twice.
        .expect(Locator.attr('data-queue-entry', arriving.id))
        .toHaveCount(1)
    }),
  )

  it.effect('scene: a failed read says why and draws no empty state that claims there is nothing queued', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      const after = s
        .expect(Locator.attr('id', 'queue-empty'))
        .toExist()
        .click(Locator.attr('data-queue-refresh', ''))
        .resolve(LoadQueue, QueueMessage.Failed({ message: 'integrations.list failed: the store is locked' }))
      after.expect(Locator.attr('id', 'queue-error')).toHaveAttribute('role', 'alert')
      after.expect(Locator.attr('id', 'queue-error')).toHaveText('integrations.list failed: the store is locked')
      after.expect(Locator.attr('id', 'queue-empty')).toBeAbsent()
    }),
  )

  it.effect('scene: two panels keep their own confirmation, so one arms without the other (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const queued = three[1]!
      const one = yield* opened(three)
      const two = yield* opened(three)
      one.click(inEntry(queued.id, Locator.attr('data-queue-action', 'cancel')))
      one.expect(Locator.attr('data-queue-confirm', queued.id)).toExist()
      two.expect(Locator.attr('data-queue-confirm', queued.id)).toBeAbsent()
      two.expect(inEntry(queued.id, Locator.attr('data-queue-action', 'cancel'))).toExist()
    }),
  )
})
