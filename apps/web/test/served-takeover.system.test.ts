import { assert, describe, it } from '@effect/vitest'
import { chromium, type Locator, type Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { platform } from './dev-session.ts'
import { runMao, servedBundle, setupLeft, startOwnedServe } from './served-app.ts'

/**
 * A page open on this machine's server stays the same page when `mao serve restart` hands the port to a new server: no
 * reload, the composer's draft and the address kept, and what happens after the handoff reaches it once. The loopback
 * page signs in with the server's per-process `/web/local` credential, which the new server does not know: the page
 * asks for the new one when its reconnect is refused, instead of reloading onto it.
 */

const composer = (page: Page) => page.getByRole('combobox', { name: 'Message' })

const Created = Schema.Struct({ id: Schema.String })

/** Waits for what the page shows, at most a minute, and names what it waited for when it gives up. */
const seen = (locator: Locator, what: string) =>
  Effect.tryPromise(() => locator.waitFor({ state: 'visible', timeout: 60_000 })).pipe(
    Effect.catch(() =>
      Effect.flatMap(
        Effect.promise(() => locator.page().locator('body').innerText()),
        text => Effect.die(new Error(`the page never showed ${what}; it showed:\n${text.slice(0, 1_500)}`)),
      ),
    ),
  )

declare global {
  interface Window {
    __takeoverMarker?: number
  }
}

describe('web: a page survives a server takeover', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'mao serve restart under an open page: no reload, the draft kept, and a thread created after it listed once',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-served-takeover-' })
          const home = path.join(scratch, 'home')
          const project = path.join(scratch, 'project')
          for (const directory of [home, project]) yield* fs.makeDirectory(directory, { recursive: true })
          yield* fs.writeFileString(path.join(home, 'config.json'), `${JSON.stringify(setupLeft({}), null, 2)}\n`)
          const bundle = path.join(yield* servedBundle, 'mao.mjs')
          const serve = yield* startOwnedServe({
            bundle,
            home,
            cwd: project,
            // A kept successor is trusted after two seconds, so the old server leaves while the page is still open.
            env: { MAOCODE_SHARED_SERVER: 'off', MAOCODE_SERVE_PROBATION_MS: '2000' },
          })
          yield* Effect.addFinalizer(() => serve.closeOwnerPipe)
          const owner = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
          const call = (id: string, input: Schema.Json) =>
            Effect.tryPromise(() =>
              fetch(`${serve.url}/invoke/${id}`, {
                method: 'POST',
                headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' },
                body: JSON.stringify(input),
              }).then(response => response.text()),
            )
          // A thread with a message: an empty one is folded under the list's empty drafts.
          const createThread = (title: string) =>
            call('threads.create', { title }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Created))),
              Effect.tap(thread => call('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: `about ${title}` }] })),
            )

          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const page = yield* Effect.promise(() => browser.newPage({ viewport: { width: 1280, height: 800 } }))
          yield* createThread('opened before the restart')
          yield* Effect.promise(() => page.goto(serve.url))
          yield* seen(composer(page), 'the composer')
          yield* seen(page.getByText('opened before the restart', { exact: true }).first(), 'the thread created before the restart')
          const draft = 'a draft typed before the restart'
          yield* Effect.promise(() => composer(page).fill(draft))
          yield* Effect.promise(() => page.evaluate(() => void (globalThis.window.__takeoverMarker = 1)))
          let loads = 0
          page.on('load', () => (loads += 1))
          const sockets: Array<Promise<void>> = []
          page.on('websocket', socket => sockets.push(new Promise(resolve => socket.on('close', () => resolve()))))

          const restarted = yield* runMao({ bundle, home, cwd: project, args: ['serve', 'restart', '--json'] })
          assert.strictEqual(restarted.code, 0, `mao serve restart: ${restarted.stderr}${restarted.stdout}`)
          const after = 'created after the restart'
          yield* createThread(after)
          yield* seen(page.getByText(after, { exact: true }).first(), 'the thread created after the restart')
          // The page's session watch probes on a connection of its own every few seconds: once one probe after the restart
          // closed, a refused credential would already have reloaded the page.
          yield* Effect.tryPromise({
            try: async () => {
              while (sockets.length < 2) await page.waitForEvent('websocket', { timeout: 30_000 })
              await sockets[1]
            },
            catch: () => new Error(`no session probe after the restart: ${String(sockets.length)} socket(s) opened, ${String(loads)} load(s)`),
          }).pipe(Effect.orDie)

          assert.strictEqual(loads, 0, 'the page did not reload')
          assert.strictEqual(yield* Effect.promise(() => page.evaluate(() => globalThis.window.__takeoverMarker)), 1, 'the window kept its state')
          assert.include(yield* Effect.promise(() => composer(page).innerText()), draft, 'the draft is still in the composer')
          assert.strictEqual(
            yield* Effect.promise(() => page.getByText(after, { exact: true }).count()),
            1,
            'the thread created after the restart is listed once',
          )
        }).pipe(Effect.scoped),
      // Builds the CLI bundle with the web UI (shared across the system run), boots two `mao serve` and a browser.
      300_000,
    )
  })
})
