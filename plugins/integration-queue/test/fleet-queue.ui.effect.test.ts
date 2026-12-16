import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { panelIcons } from '@notrecode/web-plugin/panel'
import { Effect } from 'effect'
import type { LandingHistoryRow, LandingQueueEntry } from '../src/contracts.ts'
import { fleetQueuePanel } from '../src/ui-metadata.ts'
import { LandingFleetMessage, LandingFleetNoDeps, LoadLandingFleet, SaveFleetSetup } from '../src/ui/landing-fleet.ts'
import Island from '../src/ui/landing-fleet.ts'

/**
 * The Fleet landing queue panel: the lead's `land-queue.txt` and its `ledger.tsv` as the page shows them. What it must
 * never get wrong: the running lanes are on top and the line follows it, every row keeps one verdict on the right, a
 * refusal shows its first failing check inline (whole when opened) and never sits above "Queued #2", and two panels keep
 * their own folds.
 */

const entry = (input: Partial<LandingQueueEntry> & Pick<LandingQueueEntry, 'position' | 'id' | 'bookmark' | 'status'>): LandingQueueEntry => ({
  since: '2026-12-08 23:30:00',
  detail: null,
  lane: null,
  lander: null,
  gate: null,
  firstRed: null,
  sha: null,
  ...input,
})

const alpha = entry({ position: 3, id: '4f1c9a2b7d10', bookmark: 'l-r124-hmrb56', status: 'queued' })
const beta = entry({ position: 4, id: '7b2e4c9d1a83', bookmark: 'l-r124-boardcli', status: 'queued' })
const gamma = entry({ position: 1, id: 'd8162c4a9f70', bookmark: 'l-r124-alpha', status: 'running', lane: 1, lander: 'mac-1' })
const delta = entry({
  position: 6,
  id: '8d9e0f1a2b34',
  bookmark: 'l-r124-delta',
  status: 'refused',
  gate: 'tests',
  firstRed: 'packages/web-plugin/test/panel.system.test.ts > Panel parts > header count is the queue depth, not the history',
  detail:
    'NOT_PUSHED gate=tests first=reds new=2; first new: packages/web-plugin/test/panel.system.test.ts > Panel parts > header count is the queue depth, not the history',
})
const epsilon = entry({
  position: 5,
  id: 'c3d4e5f6a7b8',
  bookmark: 'l-r124-epsilon',
  status: 'refused',
  detail: 'CONFLICTS VISION.md plugins/agent-loop/src/turn.ts',
})

const pushed: LandingHistoryRow = {
  n: 11,
  at: '2026-12-08 23:15:02',
  bookmark: 'l-r124-zeta',
  verdict: 'pushed',
  lane: 2,
  lander: 'builder-1',
  gateSeconds: 142,
  gateText: '2m22s',
  gate: null,
  sha: '3d9f1e0',
  firstRed: null,
  detail: '(git batch of 1) 3d9f1e0 gate 2m22s (install 1 typecheck 7 lint 30 fmt 3 regen 12 map 5 features 5 tests 162 system 29 s)',
}

const historyRefused: LandingHistoryRow = {
  n: 8,
  at: '2026-12-08 22:34:51',
  bookmark: 'l-r124-delta',
  verdict: 'refused',
  lane: 2,
  lander: 'builder-1',
  gateSeconds: null,
  gateText: null,
  gate: 'tests',
  sha: null,
  firstRed: 'packages/web-plugin/test/panel.system.test.ts > Panel parts > header count is the queue depth, not the history',
  detail:
    'NOT_PUSHED gate=tests first=reds new=2; first new: packages/web-plugin/test/panel.system.test.ts > Panel parts > header count is the queue depth, not the history',
}

const opened = (entries: ReadonlyArray<LandingQueueEntry>, history: ReadonlyArray<LandingHistoryRow> = []) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(LandingFleetNoDeps, {})

    return s.resolve(LoadLandingFleet, LandingFleetMessage.Loaded({ entries: [...entries], history: [...history] }))
  })

const row = (bookmark: string) => Locator.attr('data-fleet-row', bookmark)

/** Every row in the order the panel draws it. */
const order = (s: {
  readonly all: (locator: Locator.Locator) => ReadonlyArray<{ readonly attrs?: Readonly<Record<string, string | undefined>> | undefined }>
}): ReadonlyArray<string> => s.all(Locator.attr('data-fleet-row')).map(node => node.attrs?.['data-fleet-row'] ?? '')

describe('Fleet landing queue panel', () => {
  it.effect('the panel kind is declared as data: its own island, openable more than once', () =>
    Effect.sync(() => {
      if (fleetQueuePanel._tag !== 'PanelKind') throw new Error(`the fleet view is a ${fleetQueuePanel._tag}, not a panel kind`)
      assert.strictEqual(fleetQueuePanel.plugin, 'integration-queue')
      assert.strictEqual(fleetQueuePanel.title, 'Fleet landing queue')
      assert.strictEqual(fleetQueuePanel.multiple, true)
      assert.deepStrictEqual(fleetQueuePanel.source, { _tag: 'Island', module: '@notrecode/integration-queue/ui/landing-fleet' })
      assert.isDefined(Island.component)
      assert.isDefined(Island.events)
    }),
  )

  it.effect('scene: running, then the line, then the verdicts, each row with one right-hand verdict and no helper copy', () =>
    Effect.gen(function* () {
      const s = yield* opened([alpha, gamma, beta], [pushed, historyRefused])
      s.expect(Locator.attr('data-panel-header')).toHaveText(/Fleet landing queue[\s\S]*Refresh/u)
      // The header count is the live queue: the running lanes plus the line, never the verdicts under them.
      assert.strictEqual(s.get(Locator.attr('data-panel-count')).attrs?.['data-panel-count'], '3')
      // The intro paragraph, the two section notes and the folded "Why" button are gone.
      s.expect(Locator.text('The lead’s land queue', { exact: false })).toBeAbsent()
      s.expect(Locator.text('The lane gating this batch', { exact: false })).toBeAbsent()
      s.expect(Locator.text('Popped top first', { exact: false })).toBeAbsent()
      s.expect(Locator.attr('data-fleet-why')).toBeAbsent()
      assert.deepStrictEqual(order(s), ['l-r124-alpha', 'l-r124-hmrb56', 'l-r124-boardcli', 'l-r124-zeta', 'l-r124-delta'])
      s.expect(Locator.attr('data-fleet-group', 'running')).toHaveText('Landing now1')
      s.expect(Locator.attr('data-fleet-group', 'queued')).toHaveText('Queued2')
      s.expect(Locator.inside(row('l-r124-alpha'), Locator.attr('data-fleet-lane'))).toHaveText('· lane 1 · mac-1')
      s.expect(Locator.inside(row('l-r124-alpha'), Locator.attr('data-fleet-meta'))).toHaveText('2026-12-08 23:30:00')
      s.expect(Locator.inside(row('l-r124-alpha'), Locator.attr('data-fleet-verdict'))).toHaveText('Landing')
      s.expect(Locator.inside(row('l-r124-hmrb56'), Locator.attr('data-fleet-verdict'))).toHaveText('Queued #1')
      s.expect(Locator.inside(row('l-r124-boardcli'), Locator.attr('data-fleet-verdict'))).toHaveText('Queued #2')
      s.expect(Locator.inside(row('l-r124-zeta'), Locator.attr('data-fleet-lane'))).toHaveText('· lane 2 · builder-1')
      s.expect(Locator.inside(row('l-r124-zeta'), Locator.attr('data-fleet-verdict'))).toHaveText('Pushed 3d9f1e0')
      // A settled verdict is not drawn twice when the file still holds its line.
      s.expect(row('l-r124-delta')).toHaveCount(1)
      s.expect(Locator.attr('data-fleet-section', 'waiting')).toBeAbsent()
    }),
  )

  it.effect('scene: a refusal keeps its first failing check inline and opens it whole', () =>
    Effect.gen(function* () {
      const s = yield* opened([gamma, alpha], [historyRefused])
      s.expect(Locator.inside(row('l-r124-hmrb56'), Locator.attr('data-fleet-check'))).toBeAbsent()
      s.expect(Locator.attr('data-fleet-check', 'l-r124-delta')).toHaveAttribute('aria-expanded', 'false')
      // Closed, the line leads with the gate and the assertion that failed, not the file path.
      s.expect(Locator.attr('data-fleet-check', 'l-r124-delta')).toHaveText('tests · header count is the queue depth, not the history')
      // Opening the row swaps that same line for the whole first red, path and suite chain included, once.
      s.click(Locator.attr('data-fleet-check', 'l-r124-delta'))
        .expect(Locator.attr('data-fleet-check', 'l-r124-delta'))
        .toHaveAttribute('aria-expanded', 'true')
        .expect(Locator.attr('data-fleet-check', 'l-r124-delta'))
        .toHaveText('tests · packages/web-plugin/test/panel.system.test.ts > Panel parts > header count is the queue depth, not the history')
        .expect(Locator.attr('data-fleet-check', 'l-r124-delta'))
        .toHaveCount(1)
      s.click(Locator.attr('data-fleet-check', 'l-r124-delta'))
        .expect(Locator.attr('data-fleet-check', 'l-r124-delta'))
        .toHaveText('tests · header count is the queue depth, not the history')
      // A queue line the ledger refused while the file still holds it shows the same inline check.
      const held = yield* opened([delta, alpha])
      held.expect(Locator.attr('data-fleet-check', 'l-r124-delta')).toExist()
      held.expect(Locator.inside(row('l-r124-delta'), Locator.attr('data-fleet-verdict'))).toHaveText('Refused')
    }),
  )

  it.effect('scene: a refusal never sits above "Queued #2", whatever the file order', () =>
    Effect.gen(function* () {
      const s = yield* opened([epsilon, alpha, beta])
      assert.deepStrictEqual(order(s), ['l-r124-hmrb56', 'l-r124-boardcli', 'l-r124-epsilon'])
      s.expect(Locator.inside(row('l-r124-hmrb56'), Locator.attr('data-fleet-verdict'))).toHaveText('Queued #1')
      s.expect(Locator.inside(row('l-r124-boardcli'), Locator.attr('data-fleet-verdict'))).toHaveText('Queued #2')
      s.expect(Locator.inside(row('l-r124-epsilon'), Locator.attr('data-fleet-verdict'))).toHaveText('Refused')
      s.expect(Locator.attr('data-fleet-check', 'l-r124-epsilon')).toHaveText('conflicts · VISION.md plugins/agent-loop/src/turn.ts')
    }),
  )

  it.effect('scene: a verdict keeps its own glyph, so a refusal never reads as pending', () =>
    Effect.gen(function* () {
      const s = yield* opened([gamma, alpha], [pushed, historyRefused])
      const glyph = (bookmark: string) => s.get(Locator.inside(row(bookmark), Locator.attr('data-fleet-glyph')))?.attrs?.['class'] ?? ''
      assert.include(glyph('l-r124-zeta'), panelIcons.check)
      assert.include(glyph('l-r124-delta'), panelIcons.xCircle)
      assert.include(glyph('l-r124-alpha'), panelIcons.bolt)
      assert.notInclude(glyph('l-r124-delta'), panelIcons.clock)
      assert.notInclude(glyph('l-r124-hmrb56'), panelIcons.clock)
    }),
  )

  it.effect('scene: a row keeps one timestamp chip and one lane chip, and its check keeps the whole failing text', () =>
    Effect.gen(function* () {
      const s = yield* opened([gamma, epsilon])
      // The timestamp is its own chip (the landing id is data, not a third line a phone has no room for).
      s.expect(Locator.inside(row('l-r124-alpha'), Locator.attr('data-fleet-meta'))).toHaveText('2026-12-08 23:30:00')
      s.expect(Locator.inside(row('l-r124-epsilon'), Locator.attr('data-fleet-meta'))).toHaveText('2026-12-08 23:30:00')
      // The check line lives inside the row head, so its 100% basis is the head (340 px at 390), never the row's
      // padding box: that is what kept the card inside the viewport (round 3, the phone overflow).
      s.expect(Locator.inside(row('l-r124-epsilon'), Locator.attr('data-fleet-head'))).toHaveText(/conflicts · VISION\.md/u)
      s.expect(Locator.inside(row('l-r124-epsilon'), Locator.attr('data-fleet-check'))).toHaveCount(1)
      s.expect(Locator.inside(row('l-r124-epsilon'), Locator.attr('data-fleet-verdict'))).toHaveText('Refused')
      // A row with no lane draws no separator at all; the checks stay one line per row.
      s.expect(Locator.inside(row('l-r124-epsilon'), Locator.attr('data-fleet-lane'))).toBeAbsent()
    }),
  )

  it.effect('scene: two panels keep their own fold', () =>
    Effect.gen(function* () {
      const first = yield* opened([alpha], [historyRefused])
      const second = yield* opened([alpha], [historyRefused])
      first.click(Locator.attr('data-fleet-check', 'l-r124-delta'))
      first.expect(Locator.attr('data-fleet-check', 'l-r124-delta')).toHaveAttribute('aria-expanded', 'true')
      second.expect(Locator.attr('data-fleet-check', 'l-r124-delta')).toHaveAttribute('aria-expanded', 'false').expect(row('l-r124-delta')).toExist()
      second
        .click(Locator.attr('data-fleet-check', 'l-r124-delta'))
        .expect(Locator.attr('data-fleet-check', 'l-r124-delta'))
        .toHaveAttribute('aria-expanded', 'true')
      first.expect(Locator.attr('data-fleet-check', 'l-r124-delta')).toHaveAttribute('aria-expanded', 'true')
    }),
  )

  it.effect('scene: an empty queue says so, and a failed read never draws the empty state', () =>
    Effect.gen(function* () {
      const empty = yield* opened([])
      empty.expect(Locator.attr('data-fleet-empty')).toHaveText(/The queue is empty[\s\S]*Nothing is queued to land yet/u)
      const failed = yield* Effect.gen(function* () {
        const s = yield* HtmlScene.make(LandingFleetNoDeps, {})

        return s.resolve(LoadLandingFleet, LandingFleetMessage.Failed({ message: 'the queue’s ledger could not be read at /fleet/ledger.tsv' }))
      })
      failed
        .expect(Locator.attr('data-fleet-error'))
        .toHaveText(/the queue’s ledger could not be read at \/fleet\/ledger\.tsv/u)
        .expect(Locator.attr('data-fleet-empty'))
        .toBeAbsent()
        .expect(Locator.attr('data-fleet-setup'))
        .toBeAbsent()
        .expect(row('l-r124-alpha'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an unconfigured fleet draws its setup form prefilled, and Save sends both paths together', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LandingFleetNoDeps, {})
      s.resolve(LoadLandingFleet, LandingFleetMessage.Setup({ queue: '/fleet/land-queue.txt', ledger: '/fleet/ledger.tsv' }))
        .expect(Locator.attr('data-fleet-setup'))
        .toExist()
        .expect(Locator.attr('data-fleet-error'))
        .toBeAbsent()
        .expect(Locator.attr('data-fleet-empty'))
        .toBeAbsent()
        .expect(Locator.attr('data-fleet-queue-input'))
        .toHaveValue('/fleet/land-queue.txt')
        .expect(Locator.attr('data-fleet-ledger-input'))
        .toHaveValue('/fleet/ledger.tsv')
        .expect(Locator.attr('data-fleet-save'))
        .toExist()
      s.click(Locator.attr('data-fleet-save'))
        .expectExact(SaveFleetSetup.make({ queue: '/fleet/land-queue.txt', ledger: '/fleet/ledger.tsv' }))
        .resolve(SaveFleetSetup, LandingFleetMessage.SaveFailed({ message: 'the path must be absolute' }))
      s.expect(Locator.attr('data-fleet-setup-error')).toHaveText('the path must be absolute')
      s.click(Locator.attr('data-fleet-save'))
        .expectExact(SaveFleetSetup.make({ queue: '/fleet/land-queue.txt', ledger: '/fleet/ledger.tsv' }))
        .resolve(SaveFleetSetup, LandingFleetMessage.Saved())
      // Saving reloads the queue; once it answers, the setup form is gone.
      s.resolve(LoadLandingFleet, LandingFleetMessage.Loaded({ entries: [alpha], history: [] }))
      s.expect(Locator.attr('data-fleet-setup')).toBeAbsent()
      s.expect(row('l-r124-hmrb56')).toExist()

      // Save waits until both paths are present.
      const blank = yield* HtmlScene.make(LandingFleetNoDeps, {})
      blank
        .resolve(LoadLandingFleet, LandingFleetMessage.Setup({ queue: '', ledger: '/fleet/ledger.tsv' }))
        .expect(Locator.attr('data-fleet-save'))
        .toHaveAttribute('disabled', '')
    }),
  )
})
