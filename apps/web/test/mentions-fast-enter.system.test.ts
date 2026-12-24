import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { composerValue, fill, onCalls, platform, press, seeAttached, seeText } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { Effect, FileSystem, Path } from 'effect'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * Enter pressed while the `@` list still looks up the letter just typed. The lookup is a real `fs.mentions` call of a
 * real server: the test holds its frame on the page's side, as a slow line does, or spoils its input so the server
 * refuses it. The rest is the composer's own.
 */

const field = '#message-draft'
const menu = '#mentions'
const answer = { text: ['Noted.'] }

/** What happens to the page's file lookups: they pass, or wait in `held`. */
interface Line {
  mode: 'pass' | 'hold'
  /** Sends a held lookup, `spoiled` with an input the server refuses. */
  readonly held: Array<(spoiled: boolean) => void>
}

/** Puts the line between the page and the server, from the page's next load on. */
const throughLine = (page: Page, line: Line) =>
  Effect.promise(async () => {
    await page.routeWebSocket(
      () => true,
      ws => {
        const server = ws.connectToServer()
        onCalls(ws, message => {
          const frame = String(message)
          if (line.mode === 'pass' || !frame.includes('"operation":"fs.mentions"')) return server.send(message)
          line.held.push(spoiled => server.send(spoiled ? frame.replace(/"limit":\d+/u, '"limit":"none"') : frame))
        })
        server.onMessage(message => ws.send(message))
      },
    )
    await page.reload()
  })

/** The lookups held so far reach the server, and later ones pass. */
const release = (line: Line, spoiled = false) =>
  Effect.sync(() => {
    line.mode = 'pass'
    const held = line.held.splice(0)
    assert.isAbove(held.length, 0, 'the lookup was held')
    for (const send of held) send(spoiled)
  })

const seeBusy = (page: Page) => Effect.promise(() => page.locator(`${menu}[aria-busy="true"]`).waitFor({ state: 'attached', timeout: 20_000 }))

const seeClosed = (page: Page) => Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 20_000 }))

const draftOf = (page: Page) => Effect.promise(() => composerValue(page.locator(field)))

const sentCount = (page: Page, text: string) =>
  Effect.promise(() => page.locator('#messages').innerText()).pipe(Effect.map(messages => messages.split(text).length - 1))

/** `read @file:` with its rows on screen, then one more letter whose lookup stays on the line. */
const typeOn = (page: Page, line: Line, letter: string) =>
  Effect.gen(function* () {
    line.mode = 'pass'
    line.held.length = 0
    yield* fill(page, field, '')
    yield* seeClosed(page)
    yield* fill(page, field, 'read @file:')
    yield* Effect.promise(() => page.locator(`${menu}[aria-busy="false"] [data-mention="file"]`).first().waitFor({ state: 'attached', timeout: 20_000 }))
    line.mode = 'hold'
    yield* press(page, field, letter)
    yield* seeBusy(page)
  })

describe('web: Enter while the mention list refreshes', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Enter and Tab wait for the refreshed list, a lookup that is late or refused leaves the draft unsent, and no other key waits',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fast-enter-' }))
          yield* fs.writeFileString(path.join(project, 'alpha.ts'), 'export {}\n')
          yield* fs.writeFileString(path.join(project, 'part-one.ts'), 'export {}\n')
          const { open, pageErrors } = yield* openLiveSession(JSON.stringify([answer, answer]), { devArgs: ['--project', project] })
          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })
          yield* seeAttached(page, field)
          yield* fill(page, field, 'First message')
          yield* press(page, field, 'Enter')
          yield* seeText(page, '#messages', 'Noted.')
          const line: Line = { mode: 'pass', held: [] }
          yield* throughLine(page, line)
          yield* seeAttached(page, field)

          for (const key of ['Enter', 'Tab']) {
            yield* typeOn(page, line, 'p')
            yield* press(page, field, key)
            assert.strictEqual(yield* draftOf(page), 'read @file:p', `${key} takes no row of the earlier list and sends nothing`)
            yield* release(line)
            yield* seeClosed(page)
            assert.strictEqual(yield* draftOf(page), 'read @file:part-one.ts ', `${key} takes the first row of the refreshed list`)
          }

          // The line never answers: the list closes by itself and the words stay.
          yield* typeOn(page, line, 'p')
          yield* press(page, field, 'Enter')
          yield* seeClosed(page)
          assert.isAbove(line.held.length, 0, 'the lookup is still out')
          assert.strictEqual(yield* draftOf(page), 'read @file:p', 'a late lookup leaves the draft')

          // The server refuses the lookup, after Enter and before it.
          yield* typeOn(page, line, 'p')
          yield* press(page, field, 'Enter')
          yield* release(line, true)
          yield* seeClosed(page)
          assert.strictEqual(yield* draftOf(page), 'read @file:p', 'a refused lookup leaves the draft')
          yield* typeOn(page, line, 'p')
          yield* release(line, true)
          yield* Effect.promise(() => page.locator(`${menu} [role="alert"]`).waitFor({ state: 'attached', timeout: 20_000 }))
          yield* press(page, field, 'Enter')
          yield* seeClosed(page)
          assert.strictEqual(yield* draftOf(page), 'read @file:p', 'Enter on a list that could not be read closes it')

          // Shift+Enter and letters reach the field while the lookup is out, also after a held Enter.
          yield* typeOn(page, line, 'p')
          yield* press(page, field, 'Enter')
          yield* press(page, field, 'a')
          assert.strictEqual(yield* draftOf(page), 'read @file:pa', 'a letter is typed at once')
          yield* press(page, field, 'Shift+Enter')
          assert.strictEqual(yield* draftOf(page), 'read @file:pa\n', 'Shift+Enter breaks the line at once')

          // A sent mention is drawn as its chip, without `@file:`.
          assert.strictEqual(yield* sentCount(page, 'read '), 0, 'none of these Enters sent a message')

          // Nothing matches: there is no mention to complete, so Enter sends as it does on a list that says so.
          yield* typeOn(page, line, 'z')
          yield* press(page, field, 'Enter')
          yield* release(line)
          yield* seeText(page, '#messages', 'read z')
          assert.strictEqual(yield* sentCount(page, 'read '), 1, 'it is sent once')
          assert.strictEqual(yield* draftOf(page), '', 'the sent draft leaves the field')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the server, then two messages and eight short lookups, one of them left waiting for its second.
      liveTimeout,
    )
  })
})
