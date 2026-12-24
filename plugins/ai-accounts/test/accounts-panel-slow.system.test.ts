import { assert, describe, it } from '@effect/vitest'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Deferred, Effect } from 'effect'
import { liveTimeout, openLiveSession, paletteRow, platform, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { addAccounts, readLimits } from './panel-accounts.ts'

const artifacts = new URL('../artifacts', import.meta.url).pathname

/**
 * The AI accounts panel while the server does not answer (owner 2026-12-24: "after 1min+ still nothing useful shown
 * here"). The page read the accounts for its status bar; then every read of them is held, as a busy server holds it, and
 * the panel opens. It draws the accounts the page has and says it is refreshing, until the answer comes.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `ai-accounts-slow-{desktop,phone}-0{1-held,2-answered}.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1440, height: 900, colorScheme: 'light' },
  { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true },
]

const slowReads = ['"operation":"accounts.list"', '"operation":"accounts.recovery"'] as const

const idOf = (words: string) => /"id":"([^"]+)"/.exec(words)?.[1] ?? ''

/** From `hold` on, the page's account reads wait here until `release` sends them on; `answered` is its first list, before. */
const slowServer = Effect.fn('slow server')(function* (page: Page) {
  const answered = yield* Deferred.make<void>()
  const held: Array<() => void> = []
  const lists = new Set<string>()
  let holding = false
  yield* Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      (ws: WebSocketRoute) => {
        const server = ws.connectToServer()
        if (ws.protocols().includes('vite-hmr')) return
        ws.onMessage(message => {
          const words = String(message)
          if (words.includes(slowReads[0])) lists.add(idOf(words))
          if (holding && slowReads.some(read => words.includes(read))) held.push(() => server.send(message))
          else server.send(message)
        })
        server.onMessage(message => {
          ws.send(message)
          if (lists.has(idOf(String(message)))) Deferred.doneUnsafe(answered, Effect.void)
        })
      },
    ),
  )

  return {
    answered: Deferred.await(answered),
    hold: Effect.sync(() => {
      holding = true
    }),
    release: Effect.sync(() => {
      holding = false
      for (const send of held.splice(0)) send()
    }),
    waiting: () => held.length,
  }
})

describe('web: the AI accounts panel on a server that does not answer', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports)
      it.effect(
        `${viewport.name}: the accounts the page already read are drawn at once, and named as not yet refreshed`,
        () =>
          Effect.gen(function* () {
            const { open, home, invoke, paths, pageErrors } = yield* openLiveSession('[]', { artifacts })
            yield* addAccounts({ invoke })
            yield* readLimits({ home })
            const page = yield* open(viewport)
            const server = yield* slowServer(page)
            // The status bar's own read of the accounts, answered before the server slows down.
            yield* Effect.promise(() => page.reload())
            yield* server.answered
            yield* seeAttached(page, '#connection[data-status="connected"]')

            yield* server.hold
            yield* paletteRow({ page, query: 'Open AI accounts', value: 'action:panel.open:ai-accounts' })
            yield* seeVisible(page, '[data-ai-accounts-panel]', 60_000)
            yield* paths.shoot(page, `ai-accounts-slow-${viewport.name}-01-held.png`)
            yield* seeVisible(page, '[data-account-row="claude-work"]', 5_000)
            yield* seeText(page, '[data-accounts-refreshing]', 'Refreshing…')
            assert.isAbove(server.waiting(), 0, 'the panel still waits for the server')

            yield* seeText(page, '[data-accounts-refreshing]', 'Waiting for the server…')
            yield* paths.shoot(page, `ai-accounts-slow-${viewport.name}-03-long-wait.png`)

            yield* server.release
            yield* Effect.promise(() => page.locator('[data-accounts-refreshing]').waitFor({ state: 'detached', timeout: 20_000 }))
            yield* seeVisible(page, '[data-account-row="codex-mine"]')
            yield* paths.shoot(page, `ai-accounts-slow-${viewport.name}-02-answered.png`)
            assert.deepStrictEqual(pageErrors, [])
          }).pipe(Effect.scoped),
        liveTimeout,
      )
  })
})
