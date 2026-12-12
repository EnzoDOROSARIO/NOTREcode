// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Portal } from '../src/contracts.ts'
import { PortalListed } from '../src/contracts.ts'
import type { Process } from '@notrecode/processes/contracts'
import { Effect, Schema } from 'effect'
import { toasts } from '@notrecode/web-plugin/toast'
import scenes from '../ui/scenes.ts'
import {
  AskConfirm,
  ClosePortal,
  CopyLink,
  ExtendPortal,
  LoadPortals,
  LoadProcesses,
  MintTicket,
  OpenPortal,
  PortalsMessage,
  PortalsNoDeps,
} from '../src/ui/portals.ts'

/**
 * The Portals panel: one thread's portals from `portals.list`, opened on a port or on a process this installation runs
 * (`processes.list`), with the time each has left, an extend and a close behind a confirmation, a ticket that opens the
 * gateway URL in a browser tab and the `notre-portal:` link a teammate attaches. Nothing here opens a listener without a
 * click, and a refusal keeps the rows it read and says how to recover.
 */

/** A portal as `portals.open` and the other writes answer it: a full record. */
const portalRecord = (change: Partial<Portal> & Pick<Portal, 'id'>): Portal => ({
  thread: 't1',
  owner: 'web-dev',
  port: 5173,
  process: 'dev',
  title: 'Web dev server',
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_028_800_000,
  closedAt: null,
  status: 'open',
  ...change,
})

/** A row as `portals.list` answers it: the full record, or the same one without the port a reader may not see. */
const portal = (change: Partial<PortalListed> & Pick<PortalListed, 'id'>): PortalListed => portalRecord(change)

const process = (name: string, over: Partial<Process> = {}): Process => ({
  name,
  command: 'pnpm run dev',
  cwd: '/p/notrecode',
  thread: null,
  env: {},
  ports: { web: 5173 },
  restart: { policy: 'never', maxRestarts: 3 },
  status: 'running',
  pid: 4242,
  exitCode: null,
  restarts: 0,
  startedAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  log: `/p/home/processes/${name}.log`,
  note: null,
  terminal: false,
  ...over,
})

const button = (name: string) => HtmlLocator.role('button', { name })

const inPortal = (id: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-portal', id), locator)

const loaded = (portals: ReadonlyArray<PortalListed>, now = 1_700_000_100_000) => PortalsMessage.Loaded({ threadId: 't1', portals: [...portals], now })

const processes = (rows: ReadonlyArray<Process>) => PortalsMessage.LoadedProcesses({ processes: [...rows], error: '' })

/** The success fixture of one operation in one scene, or a failed test: a case never runs on a scene that lacks it. */
const outputOf = (scene: string, operation: string) => {
  const found = scenes.scenes.find(each => each.id === scene)
  assert.isDefined(found, `scene ${scene} is declared`)
  const answered = found.fixtures.find(each => each.operation === operation)
  assert.isDefined(answered, `${operation} is answered in scene ${scene}`)
  assert.isTrue(answered.reply.ok, `${operation} succeeds in scene ${scene}`)
  return answered.reply.ok ? answered.reply.output : undefined
}

/** The rows a scene draws, decoded through `portals.list`'s own output Schema, as the panel's Loaded takes them. */
const rowsOf = (scene: string): ReadonlyArray<PortalListed> => Schema.decodeUnknownSync(Schema.Array(PortalListed))(outputOf(scene, 'portals.list'))

describe('Portals on Effect UI', () => {
  it.effect('scene: with no thread open it says where portals come from', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, PortalsMessage.Loaded({ threadId: '', portals: [], now: 0 }))
        .resolve(LoadProcesses, processes([process('dev')]))
        .expect(Locator.text('Open a thread to see its portals'))
        .toExist()
    }),
  )

  it.effect('scene: a thread with nothing listening and no portal draws the empty state, without claiming the read failed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded(rowsOf('portals-empty')))
        .resolve(LoadProcesses, processes([]))
        .expect(Locator.attr('data-portals-empty', ''))
        .toExist()
        .expect(Locator.text('Nothing to share yet'))
        .toExist()
        .expect(HtmlLocator.role('alert'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: the populated thread folds its closed and expired portals under one Ended group, each reading as its state', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded(rowsOf('portals-populated')))
        .resolve(LoadProcesses, processes([]))
        .expect(Locator.attr('data-portals-ended', '2'))
        .toExist()
        .expect(inPortal('ptl_a1b2c3d4e5f6', Locator.text('Preview the sandbox viewer')))
        .toExist()
        // The closed row keeps what the owner's port carried: the address and the process, never a bare id.
        .expect(inPortal('ptl_a1b2c3d4e5f6', Locator.text('127.0.0.1:5173 · dev-server · local')))
        .toExist()
        .expect(inPortal('ptl_a1b2c3d4e5f6', Locator.attr('data-portal-left', 'closed')))
        .toExist()
        // The expired row is a reader's view: no port, no process name, and nothing left to extend or close.
        .expect(inPortal('ptl_z9y8x7w6v5u4', Locator.attr('data-portal-left', 'expired')))
        .toExist()
        .expect(inPortal('ptl_z9y8x7w6v5u4', button('Extend')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: the populated thread’s open portal reads its address, owner and time left at the capture’s instant, with its four actions', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      // The instant the scene captures live at (`apps/web/test/scene-captures.ts` `sceneClock`).
      s.resolve(LoadPortals, loaded(rowsOf('portals-populated'), 1_796_490_000_000))
        .resolve(LoadProcesses, processes([]))
        .expect(inPortal('ptl_k7m3n9p2q4r6', Locator.text('127.0.0.1:5173 · dev-server · local')))
        .toExist()
        .expect(inPortal('ptl_k7m3n9p2q4r6', Locator.attr('data-portal-left', '7 h 40 min left')))
        .toExist()
        .expect(inPortal('ptl_k7m3n9p2q4r6', button('Open in browser')))
        .toExist()
        .expect(inPortal('ptl_k7m3n9p2q4r6', button('Copy link')))
        .toExist()
        .expect(inPortal('ptl_k7m3n9p2q4r6', button('Extend')))
        .toExist()
        .expect(inPortal('ptl_k7m3n9p2q4r6', button('Close')))
        .toExist()
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims there is none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, PortalsMessage.Failed({ message: 'PortalRefused: nothing listens on 127.0.0.1:5173 — start the server first' }))
        .resolve(LoadProcesses, processes([process('dev')]))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('PortalRefused: nothing listens on 127.0.0.1:5173 — start the server first')
        .expect(Locator.text('No portal on this thread yet'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a row names its port, its owner and the time it has left, and a closed one says so', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      const closedWithoutPort: PortalListed = {
        id: 'ptl_b',
        thread: 't1',
        owner: 'web-dev',
        title: 'Web dev server',
        createdAt: 1_700_000_000_000,
        expiresAt: 1_700_028_800_000,
        closedAt: 1_700_000_050_000,
        status: 'closed',
      }
      s.resolve(LoadPortals, loaded([portal({ id: 'ptl_a' }), closedWithoutPort]))
        .resolve(LoadProcesses, processes([process('dev')]))
        .expect(Locator.attr('data-status', 'open'))
        .toExist()
        .expect(inPortal('ptl_a', Locator.text('127.0.0.1:5173')))
        .toExist()
        .expect(inPortal('ptl_a', Locator.attr('data-portal-left', '7 h 58 min left')))
        .toExist()
        .expect(inPortal('ptl_b', Locator.attr('data-portal-left', 'closed')))
        .toExist()
        .expect(inPortal('ptl_b', button('Close')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a running process of the thread is listed by its port with Share, and Share opens a portal on exactly it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded([]))
        .resolve(LoadProcesses, processes([process('dev', { thread: 't1' }), process('other', { thread: 't9', ports: { api: 8080 } })]))
        .expect(Locator.inside(Locator.attr('data-listening', '5173'), Locator.text('dev')))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-listening', '5173'), Locator.text('This thread')))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-listening', '8080'), Locator.text('Another thread')))
        .toExist()
        // No free-text port and no empty select until a person asks for a port nothing here lists.
        .expect(HtmlLocator.label('Port'))
        .toBeAbsent()
        .click(Locator.inside(Locator.attr('data-listening', '5173'), button('Share')))
        .expectExact(OpenPortal.make({ thread: 't1', process: 'dev', portName: 'web', title: 'dev', ttlSeconds: 28_800 }))
        .resolve(OpenPortal, PortalsMessage.Opened({ portal: portalRecord({ id: 'ptl_a' }) }))
        .expect(Locator.text('Shared 127.0.0.1:5173 · Web dev server.'))
        .toExist()
        .expectExact(LoadPortals)
        .resolve(LoadPortals, loaded([portal({ id: 'ptl_a' })]))
        // Once shared, the port says so instead of offering a second portal on it.
        .expect(Locator.inside(Locator.attr('data-listening', '5173'), Locator.attr('data-listening-shared', 'ptl_a')))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-listening', '5173'), button('Share')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Share another port opens one port field, which shares that port at the picked lifetime', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded([]))
        .resolve(LoadProcesses, processes([]))
        .click(Locator.attr('data-lifetime', '3600'))
        .click(button('Share a port'))
        .expect(button('Share'))
        .toBeDisabled()
        .type(HtmlLocator.label('Port'), '80')
        .expect(Locator.text('A port from 1024 to 65535'))
        .toExist()
        .type(HtmlLocator.label('Port'), '5173')
        .click(Locator.inside(Locator.attr('data-portal-add', ''), button('Share')))
        .expectExact(OpenPortal.make({ thread: 't1', port: 5173, ttlSeconds: 3_600 }))
        .resolve(OpenPortal, PortalsMessage.Failed({ message: 'PortalRefused: 5173 is this server’s own port — pick another one' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('PortalRefused: 5173 is this server’s own port — pick another one')
    }),
  )

  it.effect('scene: Close asks first, then closes that portal and reads the list again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded([portal({ id: 'ptl_a' })]))
        .resolve(LoadProcesses, processes([]))
        .click(inPortal('ptl_a', button('Close')))
        .resolve(AskConfirm, PortalsMessage.Confirmed())
        .expectExact(ClosePortal.make({ id: 'ptl_a' }))
        .resolve(ClosePortal, PortalsMessage.Closed({ portal: portalRecord({ id: 'ptl_a', status: 'closed', closedAt: 1_700_000_100_000 }) }))
        .expect(Locator.text('Closed Web dev server; every open channel ended.'))
        .toExist()
        .expectExact(LoadPortals)
        .resolve(LoadPortals, loaded([portal({ id: 'ptl_a', status: 'closed', closedAt: 1_700_000_100_000 })]))
    }),
  )

  it.effect('scene: Cancel closes the confirmation without closing the portal', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded([portal({ id: 'ptl_a' })]))
        .resolve(LoadProcesses, processes([]))
        .click(inPortal('ptl_a', button('Close')))
        .resolve(AskConfirm, PortalsMessage.Cancelled())
        .expectNone()
    }),
  )

  it.effect('scene: Extend asks first and pushes the expiry out by the selected lifetime', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded([portal({ id: 'ptl_a' })]))
        .resolve(LoadProcesses, processes([]))
        .click(Locator.attr('data-lifetime', '86400'))
        .click(inPortal('ptl_a', button('Extend')))
        .expect(Locator.attr('data-confirm', 'extend'))
        .toExist()
        .click(Locator.inside(Locator.attr('data-confirm', 'extend'), Locator.attr('data-action', 'confirm')))
        .expectExact(ExtendPortal.make({ portal: 'ptl_a', ttlSeconds: 86_400 }))
        .resolve(ExtendPortal, PortalsMessage.Extended({ portal: portalRecord({ id: 'ptl_a', expiresAt: 1_700_086_500_000 }) }))
        .expect(Locator.text('Web dev server now expires'))
        .toExist()
        .expectExact(LoadPortals)
        .resolve(LoadPortals, loaded([portal({ id: 'ptl_a', expiresAt: 1_700_086_500_000 })]))
    }),
  )

  it.effect('scene: Open in browser mints a ticket and says which URL it opened', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded([portal({ id: 'ptl_a' })]))
        .resolve(LoadProcesses, processes([]))
        .click(inPortal('ptl_a', button('Open in browser')))
        .expectExact(MintTicket.make({ id: 'ptl_a' }))
        .resolve(MintTicket, PortalsMessage.Ticked({ id: 'ptl_a', url: 'http://127.0.0.1:41234/__notre_portal/enter?t=abc', openedTab: true }))
        .expect(Locator.text('Opened in a new tab: http://127.0.0.1:41234/__notre_portal/enter?t=abc'))
        .toExist()
    }),
  )

  it.effect('scene: Copy link reads the notre-portal link for a teammate and shows it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      const heard: Array<string> = []
      const stop = toasts.subscribe(input => heard.push(input.message))
      s.resolve(LoadPortals, loaded([portal({ id: 'ptl_a' })]))
        .resolve(LoadProcesses, processes([]))
        .click(inPortal('ptl_a', button('Copy link')))
        .expectExact(CopyLink.make({ id: 'ptl_a' }))
        .resolve(CopyLink, PortalsMessage.Linked({ id: 'ptl_a', link: 'notre-portal:ptl_a', copied: true }))
        .expect(Locator.text('notre-portal:ptl_a'))
        .toExist()
        // The copied receipt leaves the panel's flow: the page toast says it.
        .expect(Locator.text('Link copied for a teammate.'))
        .toBeAbsent()
      assert.deepStrictEqual(heard, ['Link copied for a teammate.'])
      stop()
    }),
  )

  it.effect('scene: a read of processes that failed keeps the port form and says how to recover', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded([]))
        .resolve(
          LoadProcesses,
          PortalsMessage.LoadedProcesses({ processes: [], error: 'OperationDenied: processes.list is not exposed — pass a port instead' }),
        )
        .expect(Locator.text('Processes are off: share a port by its number instead.'))
        .toExist()
        .expect(button('Share a port'))
        .toExist()
    }),
  )

  it.effect('story: the confirmation is the Model, and a refused close keeps the rows', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded([portal({ id: 'ptl_a' })])).resolve(LoadProcesses, processes([]))
      s.send(PortalsMessage.ClickedClose({ id: 'ptl_a' }))
      assert.strictEqual(s.model.pending, 'close:ptl_a')
      s.resolve(AskConfirm, PortalsMessage.Confirmed())
      assert.strictEqual(s.model.busy, true)
      s.resolve(ClosePortal, PortalsMessage.Failed({ message: 'PortalRefused: no portal ptl_a on this installation' }))
      assert.strictEqual(s.model.portals.length, 1)
      assert.strictEqual(s.model.error, 'PortalRefused: no portal ptl_a on this installation')
      assert.strictEqual(s.model.busy, false)
    }),
  )

  it.effect('story: a subscription keeps the time left honest while the panel stays open', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PortalsNoDeps, {})
      s.resolve(LoadPortals, loaded([portal({ id: 'ptl_a' })])).resolve(LoadProcesses, processes([]))
      s.subscription(
        'portals:"t1"',
        PortalsMessage.Loaded({ threadId: 't1', portals: [portal({ id: 'ptl_a', expiresAt: 1_700_000_130_000 })], now: 1_700_000_120_000 }),
      )
      assert.strictEqual(s.model.now, 1_700_000_120_000)
      assert.strictEqual(s.model.portals[0]?.expiresAt, 1_700_000_130_000)
    }),
  )
})
