// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Duration, Effect, Layer, Schedule, Schema } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'
import { layoutPlugin } from '@notrecode/docklayout/plugin'
import { contribute, definePlugin, makeKernel } from '@notrecode/kernel'
import { uiContributions } from '@notrecode/runtime-contracts/ui'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { fleetCandidates, fleetHosts, fleetHostSet } from '../src/contracts.ts'
import { fleetPlugin } from '../src/plugin.ts'
import { live, startCluster } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * The Fleet panel and its status-bar count, mounted as the page mounts them, against a real coordinator with one real
 * in-process worker and one host a person named before it ever joined. Every control is a fleet.hostSet or fleet.enroll
 * call through the page's by-id path, so what the panel shows is what `notre fleet hosts` reads.
 */

const panel = { id: 'fleet.hosts', module: 'ui/fleet-panel.js' }
const chip = { slot: 'statusbar.items', id: 'fleet.count', module: 'ui/fleet-chip.js' }

const click = (element: Element) => {
  if (element instanceof HTMLElement) element.click()
}
const type = (element: Element, text: string) => {
  if (!(element instanceof HTMLInputElement)) return
  element.value = text
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

/** `appeared`, failing with what it waited for and what the panel showed instead of timing the whole test out. */
const see = (element: Element, selector: string, text?: string | RegExp) =>
  appeared(element, selector, text).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(5),
      orElse: () => Effect.die(new Error(`${selector} ${String(text ?? '')} never appeared in: ${element.textContent ?? ''}`)),
    }),
  )

const OpenedPanel = Schema.Struct({ _tag: Schema.Literal('OpenPanel'), kind: Schema.String })

/** A contributor the way the tailscale plugin is one: it adds the machines it finds around the fleet's own answer. */
const tailnet = definePlugin({
  id: 'test-tailnet',
  version: '0.0.0',
  setup: Effect.succeed([
    contribute(fleetCandidates).around({
      name: 'test-tailnet',
      wrap: next => input =>
        Effect.map(next(input), found => ({
          ...found,
          candidates: [
            ...found.candidates,
            ...['build-box', 'studio', 'wsl-box'].map(name => ({
              name,
              address: `${name}.tail0000.ts.net`,
              os: 'linux',
              online: true,
              source: 'test-tailnet',
            })),
          ],
        })),
    }),
  ]),
})

describe('fleet web surface', () => {
  // A UI contribution wrapped in `whenLoaded` twice selects no operation and registers nothing: the page then shows
  // neither the panel nor the count. The declaration is read through the real layout plugin, not the fixture's copy.
  it.live(
    'contributes the Fleet panel kind and the status-bar count',
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const services = yield* Layer.build(Layer.merge(Workspace.layer('/fleet-installation'), ShellJobs.layer))
          const kernel = yield* makeKernel([layoutPlugin(), toolsCorePlugin(), fleetPlugin({ coordinator })]).pipe(Effect.provide(services))
          const fleet = (yield* kernel.invoke(uiContributions, {})).filter(entry => entry.plugin === 'fleet')
          assert.deepStrictEqual(fleet.map(entry => `${entry._tag}:${entry.id}`).sort(), ['PanelKind:fleet.hosts', 'SlotItem:fleet.count'])
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' }))),
      ),
    10_000,
  )

  // 20 s: a real coordinator and worker over loopback, then island commands polling the operations.
  it.live(
    'the panel lists known and connected hosts, pauses, weighs and annotates one, shows the join command, and two instances keep their own open row',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: 1, plugins: [tailnet] })
          yield* cluster.kernel.invoke(fleetHostSet, { host: 'wsl-box', note: 'Windows' })
          const surface = yield* pluginSlots({
            plugin: 'fleet',
            folder: 'plugins/fleet',
            modules: [panel, chip],
            fixtures: [],
            invokeById: (operation, input) => cluster.kernel.invokeEncoded(operation, input),
          }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' })))
          const one = yield* surface.mount(panel, {})
          const two = yield* surface.mount(panel, {})
          yield* see(one, '[data-fleet-count]', '2 hosts · 1 connected')
          yield* see(one, '[data-fleet-host="worker-1"] [data-fleet-status]', 'Online')
          yield* see(one, '[data-fleet-host="wsl-box"] [data-fleet-status]', 'Never connected')
          yield* see(one, '[data-fleet-host="wsl-box"] [data-fleet-note]', 'Windows')

          click(yield* see(one, '[data-fleet-host="wsl-box"] button[aria-expanded="false"]'))
          click(yield* see(one, '[data-fleet-controls="wsl-box"] [data-fleet-pause="0"]'))
          yield* see(one, '[data-fleet-host="wsl-box"] [data-fleet-status]', 'Paused until resumed')
          click(yield* see(one, '[data-fleet-controls="wsl-box"] [data-fleet-weight="4"]'))
          yield* see(one, '[data-fleet-host="wsl-box"] [data-fleet-weight-badge]', '×4')
          type(yield* see(one, '[data-fleet-note-input="wsl-box"]'), 'Windows; at most one suite')
          click(yield* see(one, '[data-fleet-note-save="wsl-box"]:not([disabled])'))
          yield* see(one, '[data-fleet-host="wsl-box"] [data-fleet-note]', 'Windows; at most one suite')
          // Tailscale's "Edit machine name": the row reads the name, the id it joins as stays beside it.
          type(yield* see(one, '[data-fleet-name-input="wsl-box"]'), 'WSL box')
          click(yield* see(one, '[data-fleet-name-save="wsl-box"]:not([disabled])'))
          yield* see(one, '[data-fleet-host="wsl-box"] [data-fleet-name]', 'WSL box')
          yield* see(one, '[data-fleet-host="wsl-box"] [data-fleet-id]', 'wsl-box')
          const spare = (yield* cluster.kernel.invoke(fleetHosts, {})).hosts.find(host => host.id === 'wsl-box')
          assert.deepInclude(spare, { name: 'WSL box', paused: true, pausedUntil: null, weight: 4, note: 'Windows; at most one suite' })

          // Repeated panels keep their own presentation state (Writing plugins rule 7).
          assert.isNull(two.querySelector('[data-fleet-controls]'), 'the other instance did not open a row')
          for (const control of one.querySelectorAll<HTMLElement>('[data-fleet-controls] button'))
            assert.include(control.getAttribute('style'), '44px)', `${control.textContent} is a 44 px target on a phone`)

          click(yield* see(one, '[data-fleet-add]'))
          const command = (yield* see(one, '[data-fleet-join] pre', /^notre worker join ws:\/\/\S+ --token [0-9a-f]+$/u)).textContent
          // A coordinator on loopback hands the other machine an address only this one reaches: the panel says so and
          // names the setting that fixes it (dogfood 2026-12-05 evening).
          yield* see(one, '[data-fleet-join-loopback]', /Only this machine can reach 127\.0\.0\.1.*notre config set fleet\.listen/u)
          // GitHub's and Tailscale's discrete copy icon in the command's corner: it copies the command and says so.
          click(yield* see(one, '[data-fleet-join-copy][aria-label="Copy the command"]'))
          yield* see(one, '[data-fleet-join-copy][aria-label="Copied"]')
          assert.strictEqual(yield* Effect.promise(() => navigator.clipboard.readText()), command)

          // Tailscale's machines inside Add a machine: the joined `wsl-box` is left out; Set up names the machine in the command.
          yield* see(one, '[data-fleet-candidates]')
          assert.deepStrictEqual(
            [...one.querySelectorAll('[data-fleet-candidate]')].map(row => row.getAttribute('data-fleet-candidate')),
            ['build-box', 'studio'],
          )
          click(yield* see(one, '[data-fleet-setup="studio"]'))
          yield* see(one, '[data-fleet-join-target="studio"]', 'On studio, run:')
          yield* see(one, '[data-fleet-join] pre', /^notre worker join ws:\/\/\S+ --token [0-9a-f]+ --id studio$/u)

          const counted = yield* surface.mount(chip, {})
          click(yield* see(counted, '[data-fleet-chip="shown"]', '1/2 hosts · 1 paused'))
          const opened = yield* Effect.sync(() => surface.events.length).pipe(
            Effect.repeat({ until: length => length >= 1, schedule: Schedule.spaced(Duration.millis(10)) }),
            Effect.timeout(Duration.seconds(5)),
            Effect.map(() => Schema.decodeUnknownSync(OpenedPanel)(surface.events[0])),
          )
          assert.strictEqual(opened.kind, 'fleet.hosts')

          // Forget previews first (golden rule 17): what goes is shown, nothing changes until Forget is pressed again.
          click(yield* see(one, '[data-fleet-forget="wsl-box"]'))
          yield* see(
            one,
            '[data-fleet-forget-preview="wsl-box"]',
            /Would forget WSL box \(wsl-box\) with its note “Windows; at most one suite”, weight ×4, its pause/u,
          )
          assert.isDefined(
            (yield* cluster.kernel.invoke(fleetHosts, {})).hosts.find(host => host.id === 'wsl-box'),
            'a preview forgets nothing',
          )
          click(yield* see(one, '[data-fleet-forget-confirm="wsl-box"]'))
          yield* see(one, '[data-fleet-count]', '1 host · 1 connected')
          assert.isNull(one.querySelector('[data-fleet-host="wsl-box"]'))

          // A connected host is refused with the step that comes first.
          click(yield* see(one, '[data-fleet-host="worker-1"] button[aria-expanded="false"]'))
          click(yield* see(one, '[data-fleet-forget="worker-1"]'))
          yield* see(one, '[data-fleet-state="error"]', /notre fleet drain worker-1 --confirm/u)
        }),
      ),
    20_000,
  )

  // The owner pasted a command whose token had already run out while the panel still read "Valid 2m": the panel kept its
  // own ten-minute guess and a stale command on screen. It now counts down to the coordinator's own TTL and replaces the
  // command when it runs out. 10 s: a 1.5 s token, one renewal through the real coordinator.
  it.live(
    'the join command counts down to the TTL the coordinator enforces and is re-issued when it expires',
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const services = yield* Layer.build(Layer.merge(Workspace.layer('/fleet-installation'), ShellJobs.layer))
          const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator, tokenTtlMs: 1_500 })]).pipe(Effect.provide(services))
          const surface = yield* pluginSlots({
            plugin: 'fleet',
            folder: 'plugins/fleet',
            modules: [panel],
            fixtures: [],
            invokeById: (operation, input) => kernel.invokeEncoded(operation, input),
          })
          const view = yield* surface.mount(panel, {})
          click(yield* see(view, '[data-fleet-add]'))
          const first = (yield* see(view, '[data-fleet-join] pre')).textContent ?? ''
          yield* see(view, '[data-fleet-join-expiry]', /^Expires in 0:0[12] /u)
          const renewed = yield* Effect.sync(() => view.querySelector('[data-fleet-join] pre')?.textContent ?? '').pipe(
            Effect.repeat({ until: command => command !== '' && command !== first, schedule: Schedule.spaced(Duration.millis(20)) }),
            Effect.timeout(Duration.seconds(5)),
          )
          assert.match(renewed, /^notre worker join ws:\/\/\S+ --token [0-9a-f]+$/u)
          yield* see(view, '[data-fleet-join-expiry]', /^Expires in 0:0[12] /u)
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' }))),
      ),
    10_000,
  )
})
