import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@notrecode/runtime-contracts/ui'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Layer, Option } from 'effect'
import { type KeepAwakeHolder, type KeepAwakeStatus } from '../src/contracts.ts'
import { keepAwakePlugin, SleepInhibitor, type SleepInhibitorShape } from '../src/index.ts'
import { KeepAwakeChipMessage, KeepAwakeChipNoDeps, LoadStatus } from '../src/ui/chip.ts'
import { Popover, PopoverEvents } from '@effect/ui-kit'

/**
 * The keep-awake status chip (`statusbar.items`): "Keeping awake · N" while one OS sleep inhibitor is held, nothing at
 * all while nothing holds it, and a popover naming the work on click — the holder's kind, never a command line or a
 * path (`keepAwake.status`). The chip asks once at mount and again each time the person opens it, and refreshes on the
 * run events the page already receives: no timer anywhere, so a machine with nothing in flight costs nothing.
 */

const holder = (over: Partial<KeepAwakeHolder> = {}): KeepAwakeHolder => ({
  key: 'runs.drive:run-7',
  label: 'a run in flight',
  operation: 'runs.drive',
  subject: 'run-7',
  since: 1_750_000_000_000,
  ...over,
})

const status = (over: Partial<KeepAwakeStatus> = {}): KeepAwakeStatus => ({
  enabled: true,
  inhibited: true,
  inhibitor: 'caffeinate',
  keepDisplayAwake: false,
  unavailable: null,
  holders: [],
  ...over,
})

const chip = Locator.attr('data-keep-awake', 'chip')
const popover = Locator.attr('data-keep-awake', 'popover')
const holdersShown = Locator.attr('data-keep-awake-holder', '')
/** The kit's Popover is a child a scene does not run: its press on the chip is the open it asks for. */
const pressed = PopoverEvents.RequestedOpen({ triggerId: 'keep-awake-chip', reason: 'trigger-press' })

/** The inhibitor a kernel the test boots needs to load the plugin: this test draws the chip, it holds nothing. */
const noInhibitor: SleepInhibitorShape = {
  kind: 'none',
  unavailable: Effect.succeed(Option.none()),
  hold: () => Effect.succeed({ release: Effect.void }),
}

/** `ui.contributions` with no entries: the base every plugin's `contributeUi` adds to (the layout plugin's own). */
const layoutBase = definePlugin({
  id: 'layout',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

describe('the keep-awake status chip', () => {
  it.effect('is contributed to statusbar.items by the plugin', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutBase, keepAwakePlugin({ mode: 'off' })], {}).pipe(Effect.provide(Layer.succeed(SleepInhibitor, noInhibitor)))
      const entries = yield* kernel.invoke(uiContributions, { slot: 'statusbar.items' })
      assert.deepInclude(
        entries.map(entry => ({ id: entry.id, plugin: entry.plugin, slot: entry._tag === 'SlotItem' ? entry.slot : undefined })),
        { id: 'keep-awake.chip', plugin: 'keep-awake', slot: 'statusbar.items' },
      )
    }).pipe(Effect.scoped),
  )

  it.effect('draws nothing, and no pill, while no work holds the machine awake', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(KeepAwakeChipNoDeps, {})
      // `init` asks `keepAwake.status` once: the chip has no other source, and no timer.
      s.expectHas(LoadStatus.make())
      s.resolve(LoadStatus, KeepAwakeChipMessage.Loaded({ status: status() }))
      s.expect(Locator.text('Keeping awake')).toBeAbsent()
      s.expect(chip).toBeAbsent()
      s.expect(popover).toBeAbsent()
    }),
  )

  it.effect('counts the holders: one run in flight reads "Keeping awake · 1"', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(KeepAwakeChipNoDeps, {})
      s.resolve(LoadStatus, KeepAwakeChipMessage.Loaded({ status: status({ holders: [holder()] }) }))
      s.expect(chip).toHaveText('Keeping awake · 1')
      // The count is what is held, not what is clicked: the popover stays shut until someone opens it.
      s.expect(popover).toBeAbsent()
    }),
  )

  it.effect('names the work holding it on click, and asks the status again on that open', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(KeepAwakeChipNoDeps, {})
      s.resolve(LoadStatus, KeepAwakeChipMessage.Loaded({ status: status({ holders: [holder()] }) }))
      s.childEmit(Popover, 'keep-awake', pressed)
      // Opening the chip is the refresh: one read per open, never a poll.
      s.expectHas(LoadStatus.make())
      s.resolve(
        LoadStatus,
        KeepAwakeChipMessage.Loaded({
          status: status({ holders: [holder(), holder({ key: 'fleet.run', label: 'a command on a fleet worker', operation: 'fleet.run', subject: null })] }),
        }),
      )
      s.expect(popover).toExist()
      s.expect(chip).toHaveText('Keeping awake · 2')
      s.expect(holdersShown).toHaveCount(2)
      s.expect(Locator.text('a run in flight')).toExist()
      s.expect(Locator.text('a command on a fleet worker')).toExist()
      // Never a command line or a path: the popover says what the work is, nothing about how it runs.
      s.expect(Locator.text('caffeinate')).toBeAbsent()
      s.expect(Locator.text('systemd-inhibit')).toBeAbsent()
      s.expect(Locator.text('powershell')).toBeAbsent()
    }),
  )

  it.effect('closes the popover when the kit asks (the chip, a press outside, Escape), and drops the pill when the last holder lets go', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(KeepAwakeChipNoDeps, {})
      s.resolve(LoadStatus, KeepAwakeChipMessage.Loaded({ status: status({ holders: [holder()] }) }))
      s.expect(chip).toHaveText('Keeping awake · 1')
      s.childEmit(Popover, 'keep-awake', pressed)
      s.resolve(LoadStatus, KeepAwakeChipMessage.Loaded({ status: status({ holders: [holder()] }) }))
      s.expect(popover).toExist()
      s.childEmit(Popover, 'keep-awake', PopoverEvents.RequestedClose({ reason: 'outside-press' }))
      s.expect(popover).toBeAbsent()
      s.childEmit(Popover, 'keep-awake', pressed)
      s.resolve(LoadStatus, KeepAwakeChipMessage.Loaded({ status: status({ holders: [holder()] }) }))
      s.childEmit(Popover, 'keep-awake', PopoverEvents.RequestedClose({ reason: 'escape-key' }))
      // The last holder released, as a run's lifecycle event says: the status bar carries no pill at all again.
      s.subscription('runs', KeepAwakeChipMessage.Refreshed())
      s.resolve(LoadStatus, KeepAwakeChipMessage.Loaded({ status: status({ inhibited: false }) }))
      s.expect(popover).toBeAbsent()
      s.expect(chip).toBeAbsent()
    }),
  )
})
