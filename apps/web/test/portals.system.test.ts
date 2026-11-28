import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeNodeHttpServer } from '@maocode/transport'
import { fill, openSession, openThreads, platform, pressKey, seeAttached, seeText, type Viewport } from './dev-session.ts'

/**
 * The Portals panel and the status-bar count on the real app: a thread opens a portal on a listening port through the
 * panel's own form, the row shows the time it has left, "Open in browser" mints a ticket and the gateway serves the
 * forwarded page, the `mao-portal:` link appears for a teammate, Extend and Close each ask first, and the status bar
 * counts only the portals still open. At 1280 and 390 px, with the phone's buttons measured at the 44 px touch target.
 * Screenshots under `apps/web/artifacts/` with `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const title = 'Portals scratch thread'
const script = JSON.stringify([{ text: ['Nothing to run here.'] }])
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'
const phone = (viewport: Viewport) => viewport.width < 768

/** One unary operation over the dev server's HTTP door (`POST /invoke/<id>`), as the page's own connection calls it. */
const invoke = (options: { readonly server: string; readonly token: string; readonly operation: string; readonly input: Schema.Json }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.server}/invoke/${options.operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(options.input),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`${options.operation} answered ${response.status}: ${body}`))
    return body
  })

/** The page's transport URL and token, then the thread the panels read. */
const fixture = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="maocode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="maocode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    const body = yield* invoke({ server, token, operation: 'threads.create', input: { title } })
    const Created = Schema.Struct({ id: Schema.String })
    const created = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(body)
    return { thread: created.id, server, token }
  })

/** A local app the portal forwards to, on a free loopback port: the page the gateway serves through the owner. */
const fixtureServer = Effect.gen(function* () {
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1', websocket: { clientTracking: false } })
  yield* server.serve(Effect.flatMap(HttpServerRequest.HttpServerRequest, () => Effect.succeed(HttpServerResponse.text('portal fixture ok'))))
  return { port: Number(new URL(HttpServer.formatAddress(server.address)).port) }
})

/** Opens the fixture's thread from the list: a phone shows the list from the switcher's Threads tab first. */
const openThread = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openThreads(page, viewport)
    yield* seeText(page, '#threads li[data-thread]', title)
    yield* Effect.promise(() => page.locator('#threads li[data-thread] button', { hasText: title }).first().click())
    yield* seeText(page, '#thread-title', title)
  })

/**
 * Opens the palette by keyboard and runs the row `query` names. The palette's rows arrive with its actions chunk and
 * `threads.search`, so the helper waits for the wanted row and clicks it instead of pressing Enter on whatever the list
 * highlighted first.
 */
const openFromPalette = (page: Page, query: string) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', query)
    yield* Effect.promise(async () => {
      const row = page.locator('#palette-list [role="option"]', { hasText: query }).first()
      await row.waitFor({ timeout: 0 })
      await row.click()
    })
  })

const clickSelector = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** Waits for the first match: the second viewport leaves earlier rows in the same list. */
const seeFirst = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'attached', timeout: 0 }))

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

/** The actions one portal row draws, and each confirmation's own two: measured on a phone, asserted below. */
const rowActions = ['[data-portal-action="open"]', '[data-portal-action="link"]', '[data-portal-action="extend"]', '[data-portal-action="close"]']
const extendConfirm = ['[data-confirm="extend"] [data-action="confirm"]', '[data-confirm="extend"] [data-action="cancel"]']
const closeConfirm = ['[data-confirm="close"] [data-action="confirm"]', '[data-confirm="close"] [data-action="cancel"]']

describe('web: portals', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens a portal on a listening port, opens it in a browser, links it, extends and closes it, and counts it in the status bar',
      () =>
        Effect.gen(function* () {
          const { port } = yield* fixtureServer
          const { paths, open, pageErrors } = yield* openSession(script, { env: { MAOCODE_WEB_ENABLE: 'portals,processes' } })
          const data = { thread: '' }

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${name}-${viewport.name}.png`)

            if (data.thread === '') Object.assign(data, yield* fixture(page))
            yield* openThread(page, viewport)

            // The panel: its form first, saying there is no portal on the thread yet.
            yield* openFromPalette(page, 'Open Portals')
            yield* seeAttached(page, '[data-portals-panel]')
            yield* seeAttached(page, '[data-portal-form]')
            yield* shoot('portals-01-panel')

            // Open on a port through the form itself: the plugin probes it, records the portal and the row shows its time.
            yield* fill(page, '#portal-port', String(port))
            yield* fill(page, '#portal-title', 'Fixture server')
            yield* clickSelector(page, '[data-action="open"]')
            yield* seeAttached(page, '[data-portal][data-status="open"]')
            yield* seeText(page, '[data-portal][data-status="open"]', `127.0.0.1:${port}`)
            yield* seeText(page, '[data-portal][data-status="open"]', 'Fixture server')
            yield* seeText(page, '[data-portal][data-status="open"]', 'min left')
            yield* shoot('portals-02-rows')

            // "Open in browser" mints a single-use ticket: the gateway serves the forwarded app in a new tab.
            if (!phone(viewport)) {
              const [popup] = yield* Effect.promise(() =>
                Promise.all([page.waitForEvent('popup'), page.locator('[data-portal-action="open"]').first().click()]),
              )
              yield* Effect.promise(() => popup.waitForLoadState())
              const body = yield* Effect.promise(() => popup.locator('body').innerText())
              assert.include(body, 'portal fixture ok', 'the gateway forwarded to the listening app, not to the shell')
              yield* Effect.promise(() => popup.close())
              yield* seeText(page, '[data-portals-notice]', 'Opened in a new tab')
            } else {
              yield* clickSelector(page, '[data-portal-action="open"]')
              yield* seeText(page, '[data-portals-notice]', 'Opened in a new tab')
            }

            // Copy link mints the `mao-portal:` link another installation attaches. This dev installation runs without
            // a relay, so the panel shows the plugin's refusal and its recovery path instead of a dead end; the link
            // itself, and the clipboard notice, are covered by the island's scene test.
            yield* clickSelector(page, '[data-portal-action="link"]')
            yield* seeText(page, '[data-portals-error]', 'the relay plugin is not loaded')
            yield* seeText(page, '[data-portals-error]', 'mao portals ticket')
            yield* shoot('portals-03-link')

            // Extend asks first, then pushes the expiry out; the row still shows the same portal.
            yield* Effect.promise(() => page.selectOption('#portal-lifetime', '3600'))
            yield* clickSelector(page, '[data-portal-action="extend"]')
            yield* seeAttached(page, '[data-confirm="extend"]')
            yield* seeText(page, '[data-confirm="extend"]', 'Extend Fixture server to 1 h from now?')
            yield* shoot('portals-04-confirm')
            if (phone(viewport)) yield* Effect.forEach([...rowActions, ...extendConfirm], selector => seeTouchTarget(page, selector), { discard: true })
            yield* clickSelector(page, '[data-confirm="extend"] [data-action="confirm"]')
            yield* seeText(page, '[data-portals-notice]', 'Fixture server now expires')

            // The status bar counts the open portal of the focused thread: a wide screen docks the thread list, a phone
            // shows it from the switcher and comes back to the panel it left.
            yield* phone(viewport) ? openThreads(page, viewport) : Effect.void
            yield* seeText(page, '[data-statusbar] [data-portals-status]', '1 portal')
            yield* shoot('portals-05-status')
            if (phone(viewport)) {
              yield* seeTouchTarget(page, '[data-statusbar] [data-portals-status] button')
              // A phone shows one panel: the palette brings the Portals panel back from the thread list.
              yield* openFromPalette(page, 'Open Portals')
            }
            yield* seeAttached(page, '[data-portal][data-status="open"]')

            // Close asks first too; confirming ends the portal for every viewer and the row says closed.
            yield* clickSelector(page, '[data-portal][data-status="open"] [data-portal-action="close"]')
            yield* seeAttached(page, '[data-confirm="close"]')
            yield* seeText(page, '[data-confirm="close"]', 'Close Fixture server for every viewer?')
            if (phone(viewport)) yield* Effect.forEach([...rowActions, ...closeConfirm], selector => seeTouchTarget(page, selector), { discard: true })
            yield* clickSelector(page, '[data-confirm="close"] [data-action="confirm"]')
            yield* seeText(page, '[data-portals-notice]', 'every open channel ended')
            yield* seeFirst(page, '[data-portal][data-status="closed"]')
            yield* shoot('portals-06-closed')
            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors: the panel mounts, reads, writes and draws its own state')
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, opens real portals and their gateway listeners, then drives
      // two viewports of the whole panel: measured ~150 s on a loaded machine.
      240_000,
    )
  })
})
