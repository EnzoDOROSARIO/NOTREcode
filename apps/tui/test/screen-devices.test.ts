import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type Device, devicesList, devicesRevoke, relayStatus, type RelayStatus } from '@notrecode/relay/contracts'
import { Effect, Fiber, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { callsUntil, frameMatching } from './screen-frames.ts'

/**
 * The Devices screen: the relay plugin's own `tui/devices` module, opened through `/devices` in the real TUI loop, over a
 * real kernel. The relay status comes first, then one row per paired device with its exposure, its last use and what it may
 * do, and `x` revokes the picked device after a second press. Those frames are the screen's only rendering proof: the
 * plugin tests cover the operations, this one covers what a person sees.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

const at = 1_700_000_000_000

const device = (change: Pick<Device, 'id' | 'name'> & Partial<Device>): Device => ({
  did: `did:key:z6Mk${change.id}`,
  expose: ['@default'],
  expiresAt: null,
  approve: false,
  owner: false,
  ownerGrantedAt: null,
  ownerGrantedBy: null,
  confirmedAt: at,
  sas: null,
  createdAt: at,
  lastSeenAt: null,
  revokedAt: null,
  ...change,
})

/** One phone still waiting for its match code, one laptop already reaching this installation: two rows, two sections. */
const devices: ReadonlyArray<Device> = [
  device({ id: 'dev_phone', name: 'Pixel 9', confirmedAt: null, sas: 'ABCD-EFGH', createdAt: at + 1_000 }),
  device({ id: 'dev_laptop', name: 'Work laptop', approve: true, lastSeenAt: at + 60_000 }),
]

const status: RelayStatus = {
  relay: 'wss://relay.example.com',
  rendezvous: 'rdv_0123456789',
  installation: 'did:key:z6Mkinstallation',
  peerUrl: null,
  connection: 'connected',
  path: { kind: 'relay', via: 'wss://relay.example.com' },
  direct: [],
  devicePaths: [],
  sessions: 1,
  devices: 2,
  pendingPairings: 1,
  callerOwner: true,
}

/** The real contracts, with an implementation that answers the samples above and records what the TUI really sent. */
const fixture = (calls: Ref.Ref<ReadonlyArray<Call>>, paired: Ref.Ref<ReadonlyArray<Device>>) => {
  const record = (operation: string, input: Schema.Json) => Ref.update(calls, all => [...all, { operation, input }])
  return definePlugin({
    id: 'relay-fixture',
    version: '0.1.0',
    operations: [devicesList, relayStatus, devicesRevoke],
    setup: Effect.succeed([
      contribute(devicesList).impl({
        name: 'relay-fixture',
        run: input =>
          Effect.andThen(
            record('devices.list', input),
            Effect.map(Ref.get(paired), listed => ({ devices: listed })),
          ),
      }),
      contribute(relayStatus).impl({
        name: 'relay-fixture',
        run: () =>
          Effect.andThen(
            record('relay.status', {}),
            Effect.map(Ref.get(paired), listed => ({ ...status, devices: listed.length })),
          ),
      }),
      contribute(devicesRevoke).impl({
        name: 'relay-fixture',
        run: input =>
          Effect.gen(function* () {
            yield* record('devices.revoke', input)
            const found = (yield* Ref.get(paired)).find(row => row.id === input.id)
            if (found === undefined) return yield* Effect.die(new Error(`no device ${input.id}`))
            const revoked: Device = { ...found, revokedAt: at + 120_000 }
            yield* Ref.update(paired, all => all.filter(row => row.id !== input.id))

            return revoked
          }),
      }),
    ]),
  })
}

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'devices' && seen.text.includes('Devices ·') && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI loop and its frame waits run on it, so `it.live` is what the frames need. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the devices screen', () => {
  live(
    'shows the relay status, every paired device with what it may do, and revokes the picked one after a second press',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const paired = yield* Ref.make<ReadonlyArray<Device>>(devices)
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = yield* bootedConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [fixture(calls, paired)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 100, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready', 'the ready connection')

        yield* term.type('/devices')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('›'), 'the device rows')
        // The relay this installation is reachable through, first: what the screen is read for before the device rows.
        assert.include(opened.text, 'Devices · relay · 5', 'the status section comes first, with every row the screen holds')
        assert.include(opened.text, 'wss://relay.example.com · connected via wss://relay.example.com')
        assert.include(opened.text, 'did:key:z6Mkinstallation · rendezvous rdv_0123456789')
        assert.include(opened.text, '1 session · 2 devices · 1 pairing link open')
        // Then one row per device, the one waiting for its match code apart from the one already reaching this machine.
        assert.include(opened.text, '● Work laptop')
        assert.include(opened.text, 'dev_laptop · @default · seen 2023-11-14T22:14:20Z · may approve runs')
        assert.include(opened.text, '? Pixel 9', 'a device waiting for confirmation is marked, not hidden')
        assert.include(opened.text, 'match code ABCD-EFGH')
        assert.include(opened.text, '[x] Revoke twice  [esc] close')
        assert.deepStrictEqual(
          (yield* Ref.get(calls)).map(call => call.operation),
          ['devices.list', 'relay.status'],
          'two reads: the devices, then the status',
        )
        yield* snapshot('devices', opened)

        // `x` arms the revoke and runs nothing; the second press sends the picked row's own id with confirm: true.
        const beforeRevoke = (yield* Ref.get(calls)).length
        // Three status rows come first, so the phone waiting for its match code is the fourth row.
        yield* term.press('down', 'down', 'down')
        yield* term.type('x')
        const armed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === 'x',
          'the armed revoke',
        )
        assert.include(armed.text, 'press x again to run it · any other key cancels')
        assert.strictEqual((yield* Ref.get(calls)).length, beforeRevoke, 'the first press runs nothing')
        yield* snapshot('devices-armed', armed)

        yield* term.type('x')
        yield* callsUntil(calls, beforeRevoke + 1, 'devices.revoke')
        assert.deepStrictEqual((yield* Ref.get(calls)).slice(beforeRevoke), [{ operation: 'devices.revoke', input: { id: 'dev_phone', confirm: true } }])
        const revoked = yield* frameMatching(frames, seen => shows(seen, 'Pixel 9 is revoked'), 'the revoke result')
        assert.include(revoked.text, 'devices.revoke', 'the result names the operation it ran')
        assert.include(revoked.text, 'Pixel 9 is revoked · it must pair again to reach this installation')
        yield* snapshot('devices-revoked', revoked)

        // Esc goes back to the list, which reloads without the device the revoke reported.
        yield* term.press('escape')
        const reloaded = yield* frameMatching(
          frames,
          seen =>
            seen.model.overlay._tag === 'Screen' &&
            seen.model.overlay.id === 'devices' &&
            seen.text.includes('Devices · relay · 4') &&
            !seen.text.includes('Pixel 9') &&
            settled(seen),
          'the list without the revoked device',
        )
        assert.include(reloaded.text, 'wss://relay.example.com · connected via wss://relay.example.com', 'the status is still there')
        assert.deepStrictEqual((yield* Ref.get(calls)).at(-2), { operation: 'devices.list', input: {} }, 'the reload is what dropped it')

        // A revoke needs a device row: the status rows say so instead of sending an id that names none.
        const afterReload = (yield* Ref.get(calls)).length
        yield* term.press('up', 'up', 'up')
        // The first press only arms the revoke; the second runs it, and it is the one that refuses a status row.
        yield* term.type('x')
        yield* term.type('x')
        const refused = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && (seen.model.overlay.error ?? '') !== '',
          'the refusal on a status row',
        )
        assert.include(refused.text, 'a relay status row names no device to revoke: pick a device row')
        assert.strictEqual((yield* Ref.get(calls)).length, afterReload, 'nothing was revoked')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop: about 4 s here, more when the machine is loaded.
    30_000,
  )
})
