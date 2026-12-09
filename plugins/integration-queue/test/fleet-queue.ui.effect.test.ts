import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { LandingQueueEntry } from '../src/contracts.ts'
import { fleetQueuePanel } from '../src/ui-metadata.ts'
import { LandingFleetMessage, LandingFleetNoDeps, LoadLandingFleet } from '../src/ui/landing-fleet.ts'
import Island from '../src/ui/landing-fleet.ts'

/**
 * The Fleet landing queue panel: the lead's `land-queue.txt` and `landq/ledger.tsv` as the page shows them. What it must
 * never get wrong: the running line is on top with its lane and lander, the last refusal is folded until asked for, and
 * two panels keep their own folds.
 */

const entry = (input: Partial<LandingQueueEntry> & Pick<LandingQueueEntry, 'position' | 'id' | 'bookmark' | 'status'>): LandingQueueEntry => ({
  since: '2026-12-08 20:30:00',
  detail: null,
  lane: null,
  lander: null,
  ...input,
})

const alpha = entry({
  position: 1,
  id: 'aa11bb22cc33',
  bookmark: 'l-r120-alpha',
  status: 'refused',
  detail: 'CONFLICTS VISION.md plugins/agent-loop/src/turn.ts',
})
const beta = entry({ position: 2, id: 'bb22cc33dd44', bookmark: 'l-r120-beta', status: 'queued' })
const gamma = entry({ position: 3, id: 'cc33dd44ee55', bookmark: 'l-r120-gamma', status: 'running', lane: 2, lander: 'cachyos-x8664-alex' })

const opened = (entries: ReadonlyArray<LandingQueueEntry>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(LandingFleetNoDeps, {})
    return s.resolve(LoadLandingFleet, LandingFleetMessage.Loaded({ entries: [...entries] }))
  })

const row = (bookmark: string) => Locator.attr('data-fleet-row', bookmark)

describe('Fleet landing queue panel', () => {
  it.effect('the panel kind is declared as data: its own island, openable more than once', () =>
    Effect.sync(() => {
      if (fleetQueuePanel._tag !== 'PanelKind') throw new Error(`the fleet view is a ${fleetQueuePanel._tag}, not a panel kind`)
      assert.strictEqual(fleetQueuePanel.plugin, 'integration-queue')
      assert.strictEqual(fleetQueuePanel.title, 'Fleet landing queue')
      assert.strictEqual(fleetQueuePanel.multiple, true)
      assert.deepStrictEqual(fleetQueuePanel.source, { _tag: 'Island', module: '@maocode/integration-queue/ui/landing-fleet' })
      assert.isDefined(Island.component)
      assert.isDefined(Island.events)
    }),
  )

  it.effect('scene: the running line is on top with its lane and lander, then the rest in queue order', () =>
    Effect.gen(function* () {
      const s = yield* opened([alpha, beta, gamma])
      s.expect(Locator.attr('data-panel-header'))
        .toHaveText(/Fleet landing queue[\s\S]*The lead’s land queue[\s\S]*/u)
        .expect(Locator.attr('data-fleet-row'))
        .toHaveCount(3)
        .expect(Locator.inside(Locator.attr('data-fleet-section', 'running'), row('l-r120-gamma')))
        .toExist()
        .expect(row('l-r120-gamma'))
        .toHaveAttribute('data-fleet-state', 'running')
        .expect(Locator.inside(row('l-r120-gamma'), Locator.attr('data-fleet-lane')))
        .toHaveText('lane 2 · cachyos-x8664-alex')
        .expect(Locator.inside(row('l-r120-alpha'), Locator.attr('data-fleet-status')))
        .toHaveText('Refused')
        .expect(Locator.inside(row('l-r120-beta'), Locator.attr('data-fleet-status')))
        .toHaveText('Queued · #2')
        // Only a failed attempt folds a reason: a queued line's detail is who queued it, not why it stopped.
        .expect(Locator.attr('data-fleet-why', 'l-r120-beta'))
        .toBeAbsent()
        .expect(Locator.attr('data-fleet-why', 'l-r120-gamma'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a refusal is folded until asked for, then names the files or the first red', () =>
    Effect.gen(function* () {
      const s = yield* opened([alpha, gamma])
      s.expect(Locator.attr('data-fleet-why', 'l-r120-alpha')).toHaveAttribute('aria-expanded', 'false')
      s.expect(Locator.attr('data-fleet-reason')).toBeAbsent()
      s.click(Locator.attr('data-fleet-why', 'l-r120-alpha'))
        .expect(Locator.attr('data-fleet-why', 'l-r120-alpha'))
        .toHaveAttribute('aria-expanded', 'true')
        .expect(Locator.attr('data-fleet-reason', 'l-r120-alpha'))
        .toHaveText('CONFLICTS VISION.md plugins/agent-loop/src/turn.ts')
      s.click(Locator.attr('data-fleet-why', 'l-r120-alpha')).expect(Locator.attr('data-fleet-reason')).toBeAbsent()
    }),
  )

  it.effect('scene: two panels keep their own fold', () =>
    Effect.gen(function* () {
      const first = yield* opened([alpha, beta])
      const second = yield* opened([alpha, beta])
      first.click(Locator.attr('data-fleet-why', 'l-r120-alpha'))
      first.expect(Locator.attr('data-fleet-reason', 'l-r120-alpha')).toExist()
      second.expect(Locator.attr('data-fleet-reason')).toBeAbsent().expect(row('l-r120-alpha')).toExist()
      second.click(Locator.attr('data-fleet-why', 'l-r120-alpha')).expect(Locator.attr('data-fleet-reason')).toHaveCount(1)
      first.expect(Locator.attr('data-fleet-reason')).toHaveCount(1)
    }),
  )

  it.effect('scene: an empty queue says so, and a failed read never draws the empty state', () =>
    Effect.gen(function* () {
      const empty = yield* opened([])
      empty.expect(Locator.attr('data-fleet-empty')).toHaveText(/The queue is empty[\s\S]*Nothing is queued to land yet/u)
      const failed = yield* Effect.gen(function* () {
        const s = yield* HtmlScene.make(LandingFleetNoDeps, {})
        return s.resolve(LoadLandingFleet, LandingFleetMessage.Failed({ message: 'integration-queue.fleet.queue is not set' }))
      })
      failed
        .expect(Locator.attr('data-fleet-error'))
        .toHaveText(/integration-queue\.fleet\.queue is not set/u)
        .expect(Locator.attr('data-fleet-empty'))
        .toBeAbsent()
        .expect(row('l-r120-alpha'))
        .toBeAbsent()
    }),
  )
})
