import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { HostMetrics } from '../src/contracts.ts'
import { hostMonitorUi, hostStatusItems } from '../src/ui-metadata.ts'
import { HostStatus } from '../src/ui/status.ts'

/**
 * This machine in the status bar (owner round 35, r35-img7): CPU %, memory used and free disk, one declared item each,
 * offered hidden because each reads `host.metrics` every few seconds; a press opens the Host panel.
 */

const gib = 1024 ** 3

const metrics: HostMetrics = {
  host: { name: 'm1-perso', platform: 'darwin', cores: 10 },
  at: 1_700_000_004_000,
  cpuPercent: 34.5,
  load: { one: 3.2, five: 2.8, fifteen: 2.1 },
  memory: { totalBytes: 32 * gib, usedBytes: 21.4 * gib },
  disk: { path: '/Users/me/.notrecode', totalBytes: 994 * gib, availableBytes: 24 * gib },
  network: null,
  history: [],
  notrecode: [],
  threads: [],
  unavailable: [],
}

describe('the host status items', () => {
  it('declares CPU, memory and free disk in the status bar, each offered hidden', () => {
    assert.deepStrictEqual(
      hostStatusItems.map(item => [item.slot, item.id, item.title, item.hiddenByDefault]),
      [
        ['statusbar.items', 'host-monitor.cpu', 'CPU', true],
        ['statusbar.items', 'host-monitor.memory', 'Memory', true],
        ['statusbar.items', 'host-monitor.disk', 'Free disk', true],
      ],
    )
    for (const item of hostStatusItems) assert.include(hostMonitorUi, item)
  })

  it('reads each metric as Stats words it, and nothing for a probe that did not answer', () => {
    assert.deepInclude(HostStatus.readingOf('cpu', metrics), { label: 'CPU', value: '35%', fill: 34.5 })
    assert.deepInclude(HostStatus.readingOf('memory', metrics), { label: 'RAM', value: '21 GB' })
    assert.deepInclude(HostStatus.readingOf('disk', metrics), { label: 'Disk', value: '24 GB free' })
    assert.match(HostStatus.readingOf('disk', metrics)?.detail ?? '', /^Disk 24 GB free of 994 GB · \/Users\/me\/\.notrecode$/u)
    assert.isNull(HostStatus.readingOf('cpu', { ...metrics, cpuPercent: null }))
    assert.isNull(HostStatus.readingOf('disk', { ...metrics, disk: null }))
  })

  it.effect('scene: draws its reading once read, and a press opens the Host panel', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HostStatus.scene('cpu'), {})
      s.expectHas(HostStatus.read.make({ metric: 'cpu' }))
        .expect(Locator.attr('data-host-status', 'cpu'))
        .toBeAbsent()
        .resolve(HostStatus.read, HostStatus.message.Loaded({ reading: HostStatus.readingOf('cpu', metrics), meters: false }))
        .expect(Locator.attr('data-host-status', 'cpu'))
        .toHaveText('CPU35%')
        .click(Locator.attr('data-host-status', 'cpu'))
        .emitted(IslandEvents.OpenPanel({ kind: 'host', params: {} }))
    }),
  )

  it.effect('scene: draws the text alone by default, and the meter only once the statusMeters setting is on', () =>
    Effect.gen(function* () {
      const plain = yield* HtmlScene.make(HostStatus.scene('memory'), {})
      plain
        .resolve(HostStatus.read, HostStatus.message.Loaded({ reading: HostStatus.readingOf('memory', metrics), meters: false }))
        .expect(Locator.attr('data-part', 'host-status-value'))
        .toHaveText('21 GB')
        .expect(Locator.attr('data-part', 'host-status-meter'))
        .toBeAbsent()
      const metered = yield* HtmlScene.make(HostStatus.scene('memory'), {})
      metered
        .resolve(HostStatus.read, HostStatus.message.Loaded({ reading: HostStatus.readingOf('memory', metrics), meters: true }))
        .expect(Locator.attr('data-part', 'host-status-meter'))
        .toExist()
    }),
  )

  // Owner 2026-12-12: a tab opened on a busy server never showed the items. A read slower than the tick was cancelled by
  // the next tick, every tick, so none ever answered.
  it.effect('scene: a tick waits for the read in flight instead of cancelling it, and reads again once it answered', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HostStatus.scene('cpu'), {})
      s.expectExact(HostStatus.read)
        .subscription('tick', HostStatus.message.Ticked())
        .subscription('tick', HostStatus.message.Ticked())
        .check(current => assert.lengthOf(current.interrupted, 0, 'no read was cancelled'))
        .expectExact(HostStatus.read)
        .resolve(HostStatus.read, HostStatus.message.Loaded({ reading: HostStatus.readingOf('cpu', metrics), meters: false }))
        .expect(Locator.attr('data-host-status', 'cpu'))
        .toHaveText('CPU35%')
        .subscription('tick', HostStatus.message.Ticked())
        .expectExact(HostStatus.read)
        .resolve(HostStatus.read, HostStatus.message.Loaded({ reading: HostStatus.readingOf('cpu', metrics), meters: false }))
    }),
  )

  it('declares the meters setting off by default', () => {
    assert.isFalse(HostStatus.metersByDefault)
    assert.strictEqual(HostStatus.metersKey, 'host-monitor.statusMeters')
  })
})
