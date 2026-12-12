// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel, withInvocation } from '@notrecode/kernel'
import { human } from '@notrecode/kernel-test/invocation'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { makeServerClientsPlugin, serverClients, ServerConnections } from '@notrecode/server-clients'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { makeConnectionRegistry } from '@notrecode/transport'
import { Deferred, Duration, Effect, Layer, Option, Schedule, Schema } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'

/**
 * The `server-clients` web surface on the plugin UI API, mounted as the page mounts it: the status-bar chip and the
 * Clients panel, against the real plugin and a real `ConnectionRegistry` through the page's `invokeById` path. The
 * producer's declarations are asserted in `ui.test.ts`.
 */

const alice = human('alice')

const database = Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)

type InvokeById = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>
type Kernel = Effect.Success<ReturnType<typeof makeKernel>>

const chip = { slot: 'statusbar.items', id: 'server-clients.remote', module: 'ui/clients-chip.js' }
const panel = { id: 'server-clients.clients', module: 'ui/clients-panel.js' }

const surfaceOf = (invokeById: InvokeById) =>
  pluginSlots({ plugin: 'server-clients', folder: 'plugins/server-clients', modules: [chip, panel], fixtures: [], invokeById })

/** The real plugin, its own UI off (the modules under test are served by the fixture), on `registry`'s sessions. */
const kernelOn = (registry: Effect.Success<ReturnType<typeof makeConnectionRegistry>>) =>
  makeKernel([makeServerClientsPlugin({ panel: false })]).pipe(Effect.provideService(ServerConnections, registry))

/** The page's call by operation id, as the signed-in owner: an `@admin` token on a serving installation. */
const asOwner =
  (kernel: Kernel): InvokeById =>
  (operation, input) =>
    kernel.invokeEncoded(operation, input).pipe(withInvocation(alice))

/** Two remote sessions (relay is always remote) and one loopback web session; the first holds an agent turn in flight. */
const openRemoteSessions = (registry: Effect.Success<ReturnType<typeof makeConnectionRegistry>>) => {
  const first = registry.open({
    id: 'relay-a',
    transport: 'relay',
    participant: { id: 'alice', kind: 'human' },
    client: { kind: 'web', name: 'NOTREcode web', host: 'mac-studio' },
    remoteAddress: 'relay:did:a',
  })
  const second = registry.open({
    id: 'relay-b',
    transport: 'relay',
    participant: { id: 'bob', kind: 'human' },
    client: { kind: 'cli', name: 'notre', host: 'worker-a', user: 'bob' },
    remoteAddress: 'relay:did:b',
  })
  registry.open({ id: 'web', transport: 'websocket', participant: { id: 'owner', kind: 'human' }, remoteAddress: '127.0.0.1' })
  first.started({ requestId: 's1', operation: 'agent.run', kind: 'invoke', input: { thread: 't1' } })
  return { first, second }
}

/** What a page whose token lacks `@admin` gets back: the transport's wire error, not a silently empty answer. */
const denied =
  (asked: Deferred.Deferred<void>): InvokeById =>
  () =>
    Effect.andThen(
      Deferred.succeed(asked, undefined),
      Effect.fail({
        _tag: 'OperationDenied',
        operationId: 'server.clients',
        required: '@admin',
        message: 'server.clients needs @admin',
        hint: 'Add "@admin" to server.expose for this token.',
      }),
    )

/** What the chip sends up: `IslandEvents.OpenPanel`. */
const OpenedPanel = Schema.Struct({ _tag: Schema.Literal('OpenPanel'), kind: Schema.String, params: Schema.Record(Schema.String, Schema.String) })

const History = Schema.Struct({ sessions: Schema.Array(Schema.Struct({ id: Schema.String, closedAt: Schema.NullOr(Schema.Number) })) })
const closedOf = (answer: unknown) =>
  Option.match(Schema.decodeUnknownOption(History)(answer), { onNone: () => [], onSome: history => history.sessions.filter(row => row.closedAt !== null) })

const click = (element: Element) => {
  if (element instanceof HTMLElement) element.click()
}

describe('server clients web surface on Effect UI', () => {
  it.live('the chip stays hidden with nothing remote connected', () =>
    Effect.gen(function* () {
      const quiet = yield* makeConnectionRegistry()
      quiet.open({ id: 'web', transport: 'websocket', participant: { id: 'owner', kind: 'human' }, remoteAddress: '127.0.0.1' })
      const kernel = yield* kernelOn(quiet)
      const asked = yield* Deferred.make<void>()
      const surface = yield* surfaceOf((operation, input) => asOwner(kernel)(operation, input).pipe(Effect.ensuring(Deferred.succeed(asked, undefined))))
      const shown = yield* surface.mount(chip, {})
      yield* Deferred.await(asked)
      yield* appeared(shown, '[data-server-clients="hidden"]')
      assert.isNull(shown.querySelector('[data-server-clients="chip"]'), 'nothing remote connected: the status bar shows nothing')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('the chip says "2 remote clients · 1 turn running", and its list names each session, opens the thread of a call and the Clients panel', () =>
    Effect.gen(function* () {
      const registry = yield* makeConnectionRegistry()
      const kernel = yield* kernelOn(registry)
      openRemoteSessions(registry)
      const surface = yield* surfaceOf(asOwner(kernel))
      const shown = yield* surface.mount(chip, {})
      // The host hears an island's event on the island's own fiber: wait for the count, not a timer.
      const emitted = (count: number) =>
        Effect.sync(() => surface.events.length).pipe(
          Effect.repeat({ until: length => length >= count, schedule: Schedule.spaced(Duration.millis(10)) }),
          Effect.timeout(Duration.seconds(5)),
          Effect.map(() => Schema.decodeUnknownSync(OpenedPanel)(surface.events[count - 1])),
        )
      const button = yield* appeared(shown, '[data-server-clients="chip"] button', '2 remote clients · 1 turn running')
      click(button)
      yield* appeared(shown, '[data-server-clients-list] [data-server-client="web"]')
      assert.lengthOf(shown.querySelectorAll('[data-server-client]'), 3, 'two remote sessions and the page itself')
      const relay = yield* appeared(shown, '[data-server-client="relay-a"]', / · remote · /u)
      // What a session does, in words: the turn it runs in a thread, not the operation names its streams carry.
      // No threads plugin here, so `t1` has no readable title and keeps its id.
      assert.include(yield* Effect.sync(() => relay.querySelector('[data-call-thread="t1"]')?.textContent), 't1Running a turn')
      assert.notInclude(relay.textContent, 'agent.run')
      // A call that belongs to a thread opens it; the list closes as the shell opens the panel.
      click(yield* appeared(shown, '[data-open-thread="t1"]'))
      yield* appeared(shown, '[data-server-clients="chip"] button[aria-expanded="false"]')
      assert.deepEqual(yield* emitted(1), { _tag: 'OpenPanel', kind: 'thread', params: { threadId: 't1' } })
      click(button)
      click(yield* appeared(shown, '[data-open-clients-panel]'))
      assert.deepEqual(yield* emitted(2), { _tag: 'OpenPanel', kind: 'server-clients.clients', params: {} })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  // Owner round 22 (r22-img1): the list stayed open on a press anywhere else. It is the kit's Popover now, the one
  // popover contract every bar keeps; happy-dom runs none of the kit's document listeners, so the press outside, Escape
  // and the focus going back are pressed in a browser (`apps/web/test/bar-popovers.system.test.ts`).
  it.live("the list is the kit's popover: a top-layer dialog its chip controls, and the chip closes it again", () =>
    Effect.gen(function* () {
      const registry = yield* makeConnectionRegistry()
      const kernel = yield* kernelOn(registry)
      openRemoteSessions(registry)
      const surface = yield* surfaceOf(asOwner(kernel))
      const shown = yield* surface.mount(chip, {})
      const button = yield* appeared(shown, '[data-server-clients="chip"] button', '2 remote clients · 1 turn running')
      assert.strictEqual(button.getAttribute('aria-haspopup'), 'dialog', "the chip is the kit popover's trigger")
      click(button)
      const list = yield* appeared(shown, '[data-server-clients-list] [data-server-client="relay-a"]')
      assert.isNotNull(list.closest('dialog[popover]'), 'the list sits in the top layer, where no pane clips it')
      assert.strictEqual(button.getAttribute('aria-controls'), 'server-clients-list')
      click(button)
      yield* appeared(shown, '[data-server-clients="chip"] button[aria-expanded="false"]')
      yield* Effect.sync(() => shown.querySelector('[data-server-clients-list]')).pipe(
        Effect.repeat({ until: open => open === null, schedule: Schedule.spaced(Duration.millis(10)) }),
        Effect.timeout(Duration.seconds(5)),
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  // Owner round 28 (r28-img9): the rows read "Watching · thread 6d23cd3a" four times. A person knows a thread by its
  // title, the way Figma's and Google Docs' presence lists name the page someone is on.
  it.live('each thread a session holds is named by its title, and a thread nobody can read falls back to its short id', () =>
    Effect.gen(function* () {
      const registry = yield* makeConnectionRegistry()
      const kernel = yield* makeKernelWithBus([threadsPlugin, makeServerClientsPlugin({ panel: false })]).pipe(
        Effect.provideService(ServerConnections, registry),
      )
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the login redirect' }).pipe(withInvocation(alice))
      const session = registry.open({
        id: 'relay-a',
        transport: 'relay',
        participant: { id: 'alice', kind: 'human' },
        client: { kind: 'web', name: 'NOTREcode web', host: 'phone' },
        remoteAddress: 'relay:did:a',
      })
      session.started({ requestId: 'w1', operation: 'messages.watch', kind: 'stream', input: { thread: thread.id } })
      session.started({ requestId: 'w2', operation: 'messages.watch', kind: 'stream', input: { thread: 'gone1234-0000' } })
      const surface = yield* surfaceOf(asOwner(kernel))
      const shown = yield* surface.mount(chip, {})
      click(yield* appeared(shown, '[data-server-clients="chip"] button', '1 remote client'))
      const titled = yield* appeared(shown, `[data-call-thread="${thread.id}"]`, /Fix the login redirect/u)
      assert.include(titled.textContent, 'Watching')
      assert.notInclude(titled.textContent, thread.id.slice(0, 8))
      yield* appeared(shown, '[data-call-thread="gone1234-0000"]', /^gone1234Watching$/u)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('the chip renders nothing when the caller lacks @admin', () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>()
      const surface = yield* surfaceOf(denied(asked))
      const shown = yield* surface.mount(chip, {})
      yield* Deferred.await(asked)
      yield* appeared(shown, '[data-server-clients="hidden"][role="status"]')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  // Owner round 29 (r29-img6): History listed every one-call socket a browser left behind, dozens of identical rows. A
  // person thinks in devices, the way GitHub's Sessions, Google's "Your devices" and Tailscale's Machines list them: one
  // row per device, the live ones first, past sessions folded into the row's count until it is expanded.
  it.live(
    'the panel shows one row per device, live first, folds closed sessions into the count, and two instances expand on their own',
    () =>
      Effect.gen(function* () {
        const registry = yield* makeConnectionRegistry()
        const kernel = yield* kernelOn(registry)
        openRemoteSessions(registry)
        const phone = { kind: 'web' as const, name: 'NOTREcode web', platform: 'iPhone' }
        for (const id of ['p1', 'p2', 'p3', 'p4', 'p5'])
          registry.open({ id, transport: 'websocket', participant: { id: 'alice', kind: 'human' }, client: phone, remoteAddress: '100.64.0.23' }).close()
        yield* kernel
          .invokeEncoded('server.history', { limit: 50 })
          .pipe(
            withInvocation(alice),
            Effect.repeat({ until: answer => closedOf(answer).length === 5, schedule: Schedule.spaced(Duration.millis(10)) }),
            Effect.timeout(Duration.seconds(5)),
          )
        const surface = yield* surfaceOf(asOwner(kernel))
        const one = yield* surface.mount(panel, {})
        const two = yield* surface.mount(panel, {})
        yield* appeared(one, '[data-server-clients-state="count"]', '3 devices connected · 1 turn running')
        const device = yield* appeared(one, '[data-device-group="recent"] [data-server-device]', /NOTREcode web on iPhone/u)
        assert.include(device.textContent, '5 sessions', 'five closed sockets of one phone are one row with a count')
        assert.include(device.textContent, '100.64.0.23')
        assert.lengthOf(one.querySelectorAll('[data-device-group="recent"] [data-server-device]'), 1)
        assert.isNull(one.querySelector('[data-server-session]'), 'no single session is listed until a device is expanded')

        const live = [...one.querySelectorAll('[data-device-group="live"] [data-server-device]')].map(row => row.textContent ?? '')
        assert.lengthOf(live, 3, 'the live devices come first, one row each')
        const studio = live.find(text => text.includes('mac-studio')) ?? ''
        assert.include(studio, 'NOTREcode web')
        assert.include(studio, 'Running a turn', 'what a live device does, in words')

        const toggle = device.querySelector('button[aria-expanded]')
        assert.isNotNull(toggle)
        for (const button of one.querySelectorAll<HTMLElement>('button[aria-expanded]'))
          assert.match(button.style.minHeight, /^clamp\(28px, .*44px\)$/u, 'each disclosure is a pointer target, lifted to 44 px on a phone')
        if (toggle !== null) click(toggle)
        yield* appeared(one, '[data-server-device] [data-server-session="p5"]')
        assert.lengthOf(one.querySelectorAll('[data-server-session]'), 5)
        assert.isNull(two.querySelector('[data-server-session]'), 'the other instance stays folded (rule 7)')
      }).pipe(Effect.scoped, Effect.provide(database)),
    // SQLite writes through the plugin's queue, so the history waits for the rows a close records.
    15_000,
  )

  // Owner-approved (2026-12-05): end a connection from the row, the way GitHub's Sessions and Tailscale's Machines offer
  // "Revoke" / "Disconnect" on each device; revoking asks first in an alert dialog, like Host's End process.
  it.live('a live device row disconnects its sessions, and Revoke… asks in an alert dialog before revoking the paired device', () =>
    Effect.gen(function* () {
      const revoked: Array<string> = []
      const devicesRevoke = defineOperation({
        id: 'devices.revoke',
        kind: 'mutation',
        input: Schema.Struct({ id: Schema.String, confirm: Schema.Literal(true) }),
        output: Schema.Struct({ id: Schema.String }),
      })
      const devices = definePlugin({
        id: 'devices-fixture',
        version: '1.0.0',
        operations: [devicesRevoke],
        setup: Effect.succeed([
          contribute(devicesRevoke).impl({ name: 'record', strength: 'default', run: input => Effect.sync(() => (revoked.push(input.id), { id: input.id })) }),
        ]),
      })
      const registry = yield* makeConnectionRegistry()
      const kernel = yield* makeKernel([makeServerClientsPlugin({ panel: false }), devices]).pipe(Effect.provideService(ServerConnections, registry))
      const ended: Array<string> = []
      const phone = registry.open({
        id: 'relay:did:phone:web',
        transport: 'relay',
        participant: { id: 'alice', kind: 'human' },
        client: { kind: 'web', name: 'NOTREcode web', host: 'phone' },
        remoteAddress: 'relay:did:phone',
        disconnect: () => ended.push('relay:did:phone:web'),
      })
      registry.open({
        id: 'c7',
        transport: 'websocket',
        participant: { id: 'alice', kind: 'human' },
        client: { kind: 'cli', name: 'notre', host: 'laptop' },
        remoteAddress: '100.64.0.7',
        disconnect: () => {
          ended.push('c7')
        },
      })
      const surface = yield* surfaceOf(asOwner(kernel))
      const shown = yield* surface.mount(panel, {})
      const laptop = yield* appeared(shown, '[data-device-group="live"] [data-server-device]', /notre on laptop/u)
      assert.isNull(laptop.querySelector('[data-client-revoke]'), 'a token session has no paired device to revoke')
      click(yield* appeared(laptop, '[data-client-disconnect]', 'Disconnect'))
      yield* Effect.sync(() => ended.length).pipe(
        Effect.repeat({ until: count => count === 1, schedule: Schedule.spaced(Duration.millis(10)) }),
        Effect.timeout(Duration.seconds(5)),
      )
      assert.deepStrictEqual(ended, ['c7'])

      const row = yield* appeared(shown, '[data-device-group="live"] [data-server-device]', /NOTREcode web on phone/u)
      click(yield* appeared(row, '[data-client-revoke]', 'Revoke…'))
      const dialog = yield* appeared(shown, '[role="alertdialog"][data-client-revoke-confirm]', /did:phone/u)
      assert.deepStrictEqual(revoked, [], 'nothing is revoked before the confirm')
      click(yield* appeared(dialog, '[data-client-revoke-cancel]'))
      yield* Effect.sync(() => shown.querySelector('[data-client-revoke-confirm]')).pipe(
        Effect.repeat({ until: open => open === null, schedule: Schedule.spaced(Duration.millis(10)) }),
        Effect.timeout(Duration.seconds(5)),
      )
      click(yield* appeared(shown, '[data-client-revoke]'))
      click(yield* appeared(shown, '[data-client-revoke-confirm] [data-client-revoke-button]', 'Revoke device'))
      yield* Effect.sync(() => revoked.length).pipe(
        Effect.repeat({ until: count => count === 1, schedule: Schedule.spaced(Duration.millis(10)) }),
        Effect.timeout(Duration.seconds(5)),
      )
      assert.deepStrictEqual(revoked, ['did:phone'])
      phone.close()
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  // Owner-decided (2026-12-05): Revoke also ends a browser login (web.revoke), like GitHub's "Revoke session"; the browser
  // holding this page is signed out only through its own, explicit confirm.
  it.live('Revoke… ends another browser’s login after the alert dialog, and signing this browser out needs its own confirm', () =>
    Effect.gen(function* () {
      const ended: Array<{ readonly id: string }> = []
      const webRevoke = defineOperation({
        id: 'web.revoke',
        kind: 'mutation',
        input: Schema.Struct({ id: Schema.String, confirm: Schema.Literal(true) }),
        output: Schema.Struct({ id: Schema.String }),
      })
      const web = definePlugin({
        id: 'web-fixture',
        version: '1.0.0',
        operations: [webRevoke],
        setup: Effect.succeed([
          contribute(webRevoke).impl({
            name: 'record',
            strength: 'default',
            run: input => Effect.sync(() => (ended.push({ id: input.id }), { id: input.id })),
          }),
        ]),
      })
      const registry = yield* makeConnectionRegistry()
      const kernel = yield* makeKernel([makeServerClientsPlugin({ panel: false }), web]).pipe(Effect.provideService(ServerConnections, registry))
      registry.open({
        id: 'c8',
        transport: 'websocket',
        participant: { id: 'alice', kind: 'human' },
        client: { kind: 'web', name: 'NOTREcode web', host: 'pixel' },
        remoteAddress: '100.64.0.8',
        login: 'web-pixel',
      })
      const here = registry.open({
        id: 'here',
        transport: 'websocket',
        participant: { id: 'alice', kind: 'human' },
        client: { kind: 'web', name: 'NOTREcode web', host: 'mac' },
        remoteAddress: '127.0.0.1',
        login: 'web-mac',
      })
      // The page's own calls travel on its socket, so the server knows which browser is asking.
      here.started({ requestId: 'page', operation: 'server.clients', kind: 'invoke', input: {} })
      const fromHere: InvokeById = (operation, input) => kernel.invokeEncoded(operation, input).pipe(withInvocation({ ...alice, correlationId: 'here:page' }))
      const surface = yield* surfaceOf(fromHere)
      const shown = yield* surface.mount(panel, {})

      const pixel = yield* appeared(shown, '[data-device-group="live"] [data-server-device]', /NOTREcode web on pixel/u)
      click(yield* appeared(pixel, '[data-client-revoke]', 'Revoke…'))
      const dialog = yield* appeared(shown, '[role="alertdialog"][data-client-revoke-confirm]', /signs it out/u)
      assert.deepStrictEqual(ended, [], 'nothing is revoked before the confirm')
      click(yield* appeared(dialog, '[data-client-revoke-button]', 'Revoke login'))
      yield* Effect.sync(() => ended.length).pipe(
        Effect.repeat({ until: count => count === 1, schedule: Schedule.spaced(Duration.millis(10)) }),
        Effect.timeout(Duration.seconds(5)),
      )
      assert.deepStrictEqual(ended, [{ id: 'web-pixel' }])

      const mine = yield* appeared(shown, '[data-device-group="live"] [data-server-device]', /NOTREcode web on mac/u)
      click(yield* appeared(mine, '[data-client-revoke]', 'Revoke…'))
      const own = yield* appeared(shown, '[role="alertdialog"][data-client-revoke-confirm]', /the browser you are using/u)
      click(yield* appeared(own, '[data-client-revoke-button]', 'Sign out this browser'))
      yield* Effect.sync(() => ended.length).pipe(
        Effect.repeat({ until: count => count === 2, schedule: Schedule.spaced(Duration.millis(10)) }),
        Effect.timeout(Duration.seconds(5)),
      )
      assert.deepStrictEqual(ended, [{ id: 'web-pixel' }, { id: 'web-mac' }])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('a denied panel says how to recover instead of showing an empty list', () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>()
      const surface = yield* surfaceOf(denied(asked))
      const shown = yield* surface.mount(panel, {})
      yield* appeared(shown, '[data-server-clients-state="error"]', 'Add "@admin" to server.expose for this token, or run notre server clients on the server.')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  // Owner round 33 item 20: rename yourself on the server you are visiting, as Figma and Google Docs rename a guest and
  // Tailscale a machine: the row of this page edits in place (Finder, Linear), every other row stays read-only.
  it.live('the row of this page renames this browser in place: Escape leaves it, Enter keeps the new name on the server', () =>
    Effect.gen(function* () {
      const registry = yield* makeConnectionRegistry()
      const kernel = yield* kernelOn(registry)
      openRemoteSessions(registry)
      const page = registry.open({
        id: 'phone',
        transport: 'websocket',
        participant: { id: 'alice', kind: 'human' },
        client: { kind: 'web', name: 'NOTREcode web' },
        remoteAddress: '100.64.0.7',
        login: 'web-phone',
      })
      page.started({ requestId: 'p1', operation: 'server.clients', kind: 'invoke', input: {} })
      const fromPage: InvokeById = (operation, input) => kernel.invokeEncoded(operation, input).pipe(withInvocation({ ...alice, correlationId: 'phone:p1' }))
      const surface = yield* surfaceOf(fromPage)
      const shown = yield* surface.mount(chip, {})
      click(yield* appeared(shown, '[data-server-clients="chip"] button', /remote clients/u))
      yield* appeared(shown, '[data-server-client="phone"]', /This page/u)
      assert.isNull(shown.querySelector('[data-server-client="relay-a"] [data-rename-self]'), 'only this page renames itself')

      const typeInto = (field: Element, value: string, key: string) =>
        Effect.sync(() => {
          if (!(field instanceof HTMLInputElement)) return
          field.value = value
          field.dispatchEvent(new Event('input', { bubbles: true }))
          field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
        })
      click(yield* appeared(shown, '[data-server-client="phone"] [data-rename-self]'))
      yield* typeInto(yield* appeared(shown, '[data-server-client="phone"] input[data-rename-field]'), 'Typo', 'Escape')
      yield* appeared(shown, '[data-server-client="phone"] [data-rename-self]')
      assert.notInclude(shown.querySelector('[data-server-client="phone"]')?.textContent ?? '', 'Typo', 'Escape keeps the name it had')

      click(yield* appeared(shown, '[data-server-client="phone"] [data-rename-self]'))
      const field = yield* appeared(shown, '[data-server-client="phone"] input[data-rename-field]')
      assert.strictEqual(field instanceof HTMLInputElement ? field.value : '', 'NOTREcode web', 'the field opens on the name shown')
      yield* typeInto(field, 'Alex’s phone', 'Enter')
      yield* appeared(shown, '[data-server-client="phone"] [data-rename-self]')
      yield* appeared(shown, '[data-server-client="phone"]', /Alex’s phone/u)
      const live = yield* kernel.invoke(serverClients, {}).pipe(withInvocation(alice))
      assert.strictEqual(live.clients.find(each => each.id === 'phone')?.name, 'Alex’s phone', 'the server lists the new name for every viewer')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
