import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { runWorker } from '@notrecode/fleet'
import { makeToolMachine } from '@notrecode/fleet/testing'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { pairedTools, platform, seeAttached, seeGone, seeText, shootInto, type Viewport, webmcpBrowser } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import type { Page } from '@playwright/test'
import { Config, DateTime, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from 'effect'
import { panelsOf, stateOf } from './all-kinds-session.ts'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * A machine joins the fleet with an old git, a jj one release behind this one and a nearly full disk: its closed row says
 * so in short words without a press, the open row lists each once, a rested pointer or a press opens the next step, and
 * Check again sees the repair. The worker, its connection and the server are real; its programs are scripts in a
 * temporary folder and its free disk is a fixed reading. With `NOTRECODE_SCREENSHOTS=1` it refreshes
 * `plugins/fleet/artifacts/fleet-{desktop,phone}-{05-tools,06-tool-step}` and `fleet-desktop-07-tools-fine`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const Enrollment = Schema.fromJsonString(Schema.Struct({ url: Schema.String, token: Schema.String }))

/** This machine's versions, as the check compares them: the repaired machine gets the same ones, whichever host runs this. */
const Reports = Schema.fromJsonString(
  Schema.Struct({ hosts: Schema.Array(Schema.Struct({ tools: Schema.Array(Schema.Struct({ tool: Schema.String, here: Schema.NullOr(Schema.String) })) })) }),
)
/** The phone's round New button. */
const newThread = '#phone-nav-new'
const gib = 1024 ** 3

const row = '[data-fleet-host="tower"]'

/** Scrolls whichever box around the machine's row scrolls, by `distance`, an expression over `host` and `panel`. */
const scrollPanel = (distance: string) => `(() => {
  const host = document.querySelector('${row}')
  let panel = host.parentElement
  while (panel !== document.scrollingElement && !(panel.scrollHeight > panel.clientHeight && /auto|scroll/.test(getComputedStyle(panel).overflowY))) panel = panel.parentElement ?? document.scrollingElement
  panel.scrollBy({ top: ${distance}, behavior: 'instant' })
})()`

const invoke = (page: Page, operation: string, input: Schema.Json) =>
  Effect.gen(function* () {
    const meta = (name: string) => Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content'))
    return yield* invokeOperation({ server: (yield* meta('notrecode-server')) ?? '', token: (yield* meta('notrecode-token')) ?? '', operation, input })
  })

/** This machine's jj, whichever host runs the test. */
const jjHere = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'fake-jj-' })
  yield* fs.writeFileString(path.join(bin, 'jj'), "#!/bin/sh\necho 'jj 0.48.0'\n")
  yield* fs.chmod(path.join(bin, 'jj'), 0o755)

  return bin
})

const openFleet = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    const tools = yield* pairedTools(page, viewport)
    const opened = yield* tools.call('page.layout.open', { kind: 'fleet.hosts' })
    const panel = panelsOf(stateOf(opened))
      .filter(each => each.kind === 'fleet.hosts')
      .at(-1)
    yield* tools.call('page.layout.activate', { panel: panel?.id ?? '' })
    yield* seeAttached(page, row)
  })

describe('web: the tools of a fleet machine', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a machine with an old git and jj says so on its row, opens each next step, and Check again sees the repair, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '../../../plugins/fleet/artifacts') })
          const machine = yield* makeToolMachine()
          yield* machine.program('git', "echo 'git version 2.43.0'")
          yield* machine.program('flock', 'exit 0')
          const free = yield* Ref.make(Math.round(7.6 * gib))
          const own = Option.getOrElse(yield* Config.option(Config.String('PATH')), () => '/usr/bin:/bin')
          const { open, pageErrors } = yield* openLiveSession('[]', {
            env: { NOTRECODE_WEB_ENABLE: 'fleet', PATH: `${yield* jjHere}:${own}` },
            browserArgs: webmcpBrowser,
          })
          const [desktop, phone] = viewports
          if (desktop === undefined || phone === undefined) return assert.fail('two sizes')
          const page = yield* open(desktop)
          const { url, token } = yield* Schema.decodeUnknownEffect(Enrollment)(yield* invoke(page, 'fleet.enroll', {}))
          yield* Effect.forkScoped(
            Effect.scoped(
              runWorker({
                url,
                token,
                workerId: 'tower',
                slots: 4,
                homeDirectory: path.join(machine.root, 'home'),
                toolPlaces: machine.places,
                probe: Effect.map(Ref.get(free), freeDiskBytes =>
                  Option.some({ freeDiskBytes, freeMemoryBytes: 12 * gib, sampledAtMs: DateTime.toEpochMillis(DateTime.nowUnsafe()) }),
                ),
                probeEveryMs: 200,
              }),
            ),
          )
          yield* openFleet(page, desktop)
          const tool = (name: string) => `${row} [data-fleet-tool="${name}"]`
          const press = (on: Page, selector: string) => Effect.promise(() => on.locator(selector).click())
          // Nobody pressed anything: the machine was read when it joined.
          yield* seeText(page, `${row} [data-fleet-tool-line]`, '3 tools need attention')
          yield* Effect.promise(() => page.locator(`${row} button[aria-expanded="false"]`).first().click())
          yield* seeText(page, tool('git'), 'needs 2.45.0')
          // The opened row shows its line in full, so no second line repeats it.
          yield* seeText(page, `${row} [data-fleet-resources]`, 'memory free')
          yield* seeGone(page, `${row} [data-fleet-fact="Machine"]`)
          yield* seeText(page, tool('jj'), 'this machine has 0.48.0')
          yield* seeText(page, tool('free disk'), 'needs 9.8 GB')
          yield* Effect.promise(() => page.mouse.move(2, 2))
          yield* shoot(page, 'fleet-desktop-05-tools.png')
          yield* Effect.promise(() => page.locator(`${tool('free disk')} button`).hover())
          yield* seeText(page, '[data-fleet-tool-card="free disk"]', 'notre leftovers list')
          yield* shoot(page, 'fleet-desktop-06-tool-step.png')

          const small = yield* open(phone)
          yield* openFleet(small, phone)
          yield* Effect.promise(() => small.locator(`${row} button[aria-expanded="false"]`).first().click())
          yield* seeText(small, tool('git'), 'needs 2.45.0')
          yield* Effect.promise(() => small.evaluate(scrollPanel('host.getBoundingClientRect().top - panel.getBoundingClientRect().top')))
          yield* shoot(small, 'fleet-phone-05-tools.png')
          yield* press(small, `${tool('free disk')} button`)
          yield* seeText(small, `${tool('free disk')} [data-fleet-tool-step]`, 'notre leftovers list')
          yield* shoot(small, 'fleet-phone-06-tool-step.png')
          const wide = yield* Effect.promise(() => small.evaluate('document.documentElement.scrollWidth > innerWidth'))
          assert.isFalse(wide, 'nothing scrolls sideways on a phone')
          const short = yield* Effect.promise(() =>
            small.evaluate(
              `[...document.querySelectorAll('[data-fleet-tools] button')].filter(each => each.closest('pre, [data-fleet-tool-step]') === null && each.getBoundingClientRect().height < 44).length`,
            ),
          )
          assert.strictEqual(short, 0, 'every line and the check are 44 px targets')
          // The last control of the page stands clear of the round New button once the page is scrolled to its end.
          const last = small.locator(`${row} [data-fleet-controls] button`).last()
          yield* Effect.promise(() => small.evaluate(scrollPanel('panel.scrollHeight')))
          const end = yield* Effect.promise(() => last.boundingBox())
          const round = yield* Effect.promise(() => small.locator(newThread).boundingBox())
          assert.isAtMost((end?.y ?? Infinity) + (end?.height ?? 0), round?.y ?? 0, 'nothing ends under the round button')

          const [report] = (yield* Schema.decodeUnknownEffect(Reports)(yield* invoke(page, 'fleet.hostTools', { host: 'tower' }))).hosts
          const here = (name: string) => report?.tools.find(each => each.tool === name)?.here
          yield* machine.program('node', `echo 'v${here('node') ?? '24.22.3'}'`)
          yield* machine.program('pnpm', `echo '${here('pnpm') ?? '12.23.0'}'`)
          yield* machine.program('git', `echo 'git version ${here('git') ?? '2.56.0'}'`)
          yield* machine.program('jj', "echo 'jj 0.48.0'")
          yield* machine.fs.makeDirectory(path.join(machine.root, 'browsers', `chromium-${here('chromium') ?? '1255'}`), { recursive: true })
          yield* Ref.set(free, 220 * gib)
          yield* press(page, `${row} [data-fleet-tools-check]`)
          yield* seeText(page, `${row} [data-fleet-tools-fine]`, 'All 9 are fine')
          yield* seeGone(page, `${row} [data-fleet-tool-line]`)
          yield* Effect.promise(() => page.mouse.move(2, 2))
          yield* seeGone(page, '[data-fleet-tool-card]')
          yield* shoot(page, 'fleet-desktop-07-tools-fine.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeCrypto.layerDigest, NodeSocket.layerWebSocketConstructor))),
      liveTimeout,
    )
  })
})
